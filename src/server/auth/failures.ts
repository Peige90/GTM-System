// Sign-in failure counters (§3.5), stored in `gtm.auth_failures`.
// Per email: `ip:<hash>` locks after FAILURE_LIMIT failures from that IP
// bucket; `global` locks after GLOBAL_FAILURE_LIMIT failures from any bucket,
// except for buckets that signed in successfully in the last 30 days
// (`auth_trusted_ips`), so spraying from many IPs cannot lock the owner out.
// `pwchange` counts wrong current passwords on the change-password form.
import { and, eq, gt, gte, isNull, lte, or, sql } from "drizzle-orm";
import type { Db } from "../db/client";
import { authFailures, authTrustedIps, auth_user } from "../db/schema";
import {
  FAILURE_LIMIT,
  GLOBAL_FAILURE_LIMIT,
  GLOBAL_SCOPE,
  TRUSTED_IP_MAX_AGE_MS,
  hashEmail,
  hashIp,
  nextFailureState,
  normalizeEmail,
} from "./policy";

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
type Conn = Db | Tx;

/** Scope for the per-IP counter. A request without a resolvable IP shares one bucket. */
export function ipScope(ip: string | null, key: string): string {
  return `ip:${ip ? hashIp(ip, key) : "unknown"}`;
}

async function lockedUntil(db: Conn, emailHash: string, scope: string, now: Date): Promise<boolean> {
  const rows = await db
    .select({ scope: authFailures.scope })
    .from(authFailures)
    .where(and(eq(authFailures.emailHash, emailHash), eq(authFailures.scope, scope), gt(authFailures.lockedUntil, now)));
  return rows.length > 0;
}

/** Whether this IP bucket signed in successfully for this email in the last 30 days. */
export async function isTrustedIp(db: Conn, email: string, ip: string | null, key: string, now = new Date()) {
  if (!ip) return false;
  const rows = await db
    .select({ at: authTrustedIps.lastSuccessAt })
    .from(authTrustedIps)
    .where(
      and(
        eq(authTrustedIps.emailHash, hashEmail(email, key)),
        eq(authTrustedIps.ipHash, hashIp(ip, key)),
        gte(authTrustedIps.lastSuccessAt, new Date(now.getTime() - TRUSTED_IP_MAX_AGE_MS)),
      ),
    );
  return rows.length > 0;
}

/** True if the email is locked for this IP, or globally and this IP is not trusted for it. */
export async function isEmailLocked(db: Db, email: string, ip: string | null, key: string, now = new Date()) {
  const emailHash = hashEmail(email, key);
  if (await lockedUntil(db, emailHash, ipScope(ip, key), now)) return true;
  if (!(await lockedUntil(db, emailHash, GLOBAL_SCOPE, now))) return false;
  return !(await isTrustedIp(db, email, ip, key, now));
}

/**
 * Add one failure to a counter inside `tx` (row-locked, so concurrent failures
 * all count). Returns whether this failure started a new lock.
 */
export async function bumpCounter(
  tx: Tx,
  emailHash: string,
  scope: string,
  limit: number,
  isAdmin: boolean,
  now: Date,
  opts: { fixedLock?: boolean } = {},
): Promise<boolean> {
  const where = and(eq(authFailures.emailHash, emailHash), eq(authFailures.scope, scope));
  await tx.insert(authFailures).values({ emailHash, scope, count: 0, firstAt: now }).onConflictDoNothing();
  const [prev] = await tx.select().from(authFailures).where(where).for("update");
  const base = prev ? { ...prev, lockLevel: opts.fixedLock ? 0 : prev.lockLevel } : null;
  const next = nextFailureState(base, now, isAdmin, limit);
  await tx.update(authFailures).set(next).where(where);
  return next.lockLevel > (base?.lockLevel ?? 0);
}

async function isAdminEmail(tx: Tx, email: string): Promise<boolean> {
  const [user] = await tx
    .select({ role: auth_user.role })
    .from(auth_user)
    .where(eq(sql`lower(${auth_user.email})`, normalizeEmail(email)));
  return user?.role === "admin";
}

/** Record one failed sign-in on the IP counter and the global counter. */
export async function recordFailure(db: Db, email: string, ip: string | null, key: string, now = new Date()) {
  const emailHash = hashEmail(email, key);
  const globalLockStarted = await db.transaction(async (tx) => {
    const isAdmin = await isAdminEmail(tx, email);
    await bumpCounter(tx, emailHash, ipScope(ip, key), FAILURE_LIMIT, isAdmin, now);
    return bumpCounter(tx, emailHash, GLOBAL_SCOPE, GLOBAL_FAILURE_LIMIT, isAdmin, now);
  });
  if (globalLockStarted) console.warn(JSON.stringify({ event: "auth_global_lock", emailHash }));
}

/** After a successful sign-in: reset this IP's counter (and the global one unless it is locked); trust this IP bucket. */
export async function recordSuccessfulSignIn(db: Db, email: string, ip: string | null, key: string, now = new Date()) {
  const emailHash = hashEmail(email, key);
  await db.transaction(async (tx) => {
    await tx
      .delete(authFailures)
      .where(and(eq(authFailures.emailHash, emailHash), eq(authFailures.scope, ipScope(ip, key))));
    // A running global lock means an attack is under way: keep it for the other IPs.
    await tx
      .delete(authFailures)
      .where(
        and(
          eq(authFailures.emailHash, emailHash),
          eq(authFailures.scope, GLOBAL_SCOPE),
          or(isNull(authFailures.lockedUntil), lte(authFailures.lockedUntil, now)),
        ),
      );
    if (ip) {
      await tx
        .insert(authTrustedIps)
        .values({ emailHash, ipHash: hashIp(ip, key), lastSuccessAt: now })
        .onConflictDoUpdate({
          target: [authTrustedIps.emailHash, authTrustedIps.ipHash],
          set: { lastSuccessAt: now },
        });
    }
  });
}

/** Remove every counter of an email (create-admin, post-rebuild); returns how many rows were deleted. */
export async function clearFailures(db: Pick<Db, "delete">, email: string, key: string): Promise<number> {
  const rows = await db
    .delete(authFailures)
    .where(eq(authFailures.emailHash, hashEmail(email, key)))
    .returning({ scope: authFailures.scope });
  return rows.length;
}
