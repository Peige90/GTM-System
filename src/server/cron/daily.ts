import "server-only";
import { and, eq, inArray, isNull, lt, or, sql } from "drizzle-orm";
import type { Db } from "@/server/db/client";
import {
  auth_rate_limit,
  auth_session,
  auth_user,
  auth_verification,
  authFailures,
  authTrustedIps,
  importBatches,
  userAudit,
} from "@/server/db/schema";
import { MAX_LOCK_MS, TRUSTED_IP_MAX_AGE_MS } from "@/server/auth/policy";

/** Pending accounts older than this are deleted (plan M0.9, §3.5). */
export const PENDING_MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000;
/** Rate-limit rows are useless once older than the longest window (10 min); keep a margin. */
export const RATE_LIMIT_KEEP_MS = 60 * 60 * 1000;
/** Staged rows of an import hold PII: kept at most this long after upload (PLAN M0.9, M3b). */
export const STAGED_ROWS_MAX_AGE_MS = 24 * 60 * 60 * 1000;

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

/**
 * Batches `staged` or `failed` whose upload is older than 24 hours lose their
 * `staged_rows`; `staged` ones become `expired` (`failed` stays `failed`).
 * Operational metadata (PLAN Principle 1): no write lock, no data_version.
 * Runs daily from cron and, from M3b, at every stageUpload.
 */
export async function expireStaleImportBatches(tx: Db | Tx, now: Date): Promise<{ expired: number; cleared: number }> {
  const cutoff = new Date(now.getTime() - STAGED_ROWS_MAX_AGE_MS);
  const rows = await tx
    .update(importBatches)
    .set({
      stagedRows: null,
      status: sql`case when ${importBatches.status} = 'staged' then 'expired' else ${importBatches.status} end`,
    })
    .where(
      and(
        inArray(importBatches.status, ["staged", "failed"]),
        lt(importBatches.createdAt, cutoff),
        or(eq(importBatches.status, "staged"), sql`${importBatches.stagedRows} is not null`),
      ),
    )
    .returning({ status: importBatches.status });
  return { expired: rows.filter((r) => r.status === "expired").length, cleared: rows.length };
}

export type DailyCleanupResult = {
  rateLimitRows: number;
  failureRows: number;
  trustedIps: number;
  sessions: number;
  verifications: number;
  pendingUsers: number;
  /** Import batches whose staged rows were cleared; `expired` of them went staged -> expired. */
  importBatchesCleared: number;
  importBatchesExpired: number;
};

/**
 * Daily cleanup (plan M0.9). Runs as gtm_app in one transaction.
 */
export async function runDailyCleanup(db: Db, now: Date = new Date()): Promise<DailyCleanupResult> {
  return db.transaction(async (tx) => {
    const rateLimit = await tx
      .delete(auth_rate_limit)
      .where(lt(auth_rate_limit.lastRequest, now.getTime() - RATE_LIMIT_KEEP_MS))
      .returning({ id: auth_rate_limit.id });

    // A failure row matters while its window or lock is running; keep it one
    // max-lock span longer so the doubling of repeated locks still applies.
    const failureCutoff = new Date(now.getTime() - MAX_LOCK_MS);
    const failures = await tx
      .delete(authFailures)
      .where(
        and(
          lt(authFailures.firstAt, failureCutoff),
          or(isNull(authFailures.lockedUntil), lt(authFailures.lockedUntil, failureCutoff)),
        ),
      )
      .returning({ key: authFailures.emailHash });

    // Trusted sign-in IPs older than 30 days no longer exempt from the global lock.
    const trustedIps = await tx
      .delete(authTrustedIps)
      .where(lt(authTrustedIps.lastSuccessAt, new Date(now.getTime() - TRUSTED_IP_MAX_AGE_MS)))
      .returning({ key: authTrustedIps.emailHash });

    const sessions = await tx.delete(auth_session).where(lt(auth_session.expiresAt, now)).returning({ id: auth_session.id });
    const verifications = await tx
      .delete(auth_verification)
      .where(lt(auth_verification.expiresAt, now))
      .returning({ id: auth_verification.id });

    const pendingCutoff = new Date(now.getTime() - PENDING_MAX_AGE_MS);
    const expired = await tx
      .delete(auth_user)
      .where(and(eq(auth_user.status, "pending"), lt(auth_user.createdAt, pendingCutoff)))
      .returning({ id: auth_user.id, createdAt: auth_user.createdAt });
    if (expired.length > 0) {
      await tx.insert(userAudit).values(
        expired.map((u) => ({
          actorKind: "system",
          action: "pending_expired",
          targetUserId: u.id,
          // No email or name: the account is gone and the audit must not keep its PII.
          targetLabel: null,
          detail: { registeredAt: u.createdAt.toISOString(), maxAgeDays: 14 },
        })),
      );
    }

    const batches = await expireStaleImportBatches(tx, now);

    return {
      rateLimitRows: rateLimit.length,
      failureRows: failures.length,
      trustedIps: trustedIps.length,
      sessions: sessions.length,
      verifications: verifications.length,
      pendingUsers: expired.length,
      importBatchesCleared: batches.cleared,
      importBatchesExpired: batches.expired,
    };
  });
}

/** Entry point for the route: the route itself may not import the database client. */
export async function runDailyCleanupNow(): Promise<DailyCleanupResult> {
  const { getDb } = await import("@/server/db/client");
  return runDailyCleanup(getDb());
}
