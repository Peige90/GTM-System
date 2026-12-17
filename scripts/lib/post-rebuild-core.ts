// Core of scripts/post-rebuild.ts (PLAN M0.10 "Dựng lại database"), separate
// from prompting so it is tested. After a database is rebuilt from a backup,
// lock/role/password changes made after the backup are lost; so every account
// except the operator's own approved admin account is disabled until reviewed.
import { and, eq, ne, or, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import type { Pool } from "pg";
import * as schema from "../../src/server/db/schema";
import { appMeta, auth_session, auth_user, userAudit } from "../../src/server/db/schema";
import { clearFailures } from "../../src/server/auth/failures";
import { normalizeEmail } from "../../src/server/auth/policy";

export const POST_REBUILD_BAN_REASON = "post-rebuild: review and unlock";

export type PostRebuildResult = {
  keptUserId: string;
  disabled: number;
  sessionsRevoked: number;
  dataVersion: number;
  /** auth_failures rows of the kept email removed (0 = nothing matched the Keychain key). */
  failuresCleared: number;
};

/**
 * In ONE transaction: refuse unless `keepEmail` is an approved, unbanned admin;
 * set every other user to `disabled` + banned (status ⇔ ban invariant kept, no
 * ban expiry), revoke their sessions, write user_audit rows (actor_kind =
 * script), clear the kept email's failure counters, and raise
 * app_meta.data_version above its current value. `hashKey` = BETTER_AUTH_SECRET.
 */
export async function postRebuild(pool: Pool, keepEmail: string, hashKey: string): Promise<PostRebuildResult> {
  if (!hashKey || hashKey.length < 32) throw new Error("BETTER_AUTH_SECRET (at least 32 characters) is required.");
  const email = normalizeEmail(keepEmail);
  if (!email) throw new Error("Give --keep <email of your admin account>.");
  const db = drizzle(pool, { schema });
  return db.transaction(async (tx) => {
    const [keep] = await tx
      .select({ id: auth_user.id, role: auth_user.role, status: auth_user.status, banned: auth_user.banned })
      .from(auth_user)
      .where(eq(sql`lower(${auth_user.email})`, email))
      .for("update");
    if (!keep || keep.role !== "admin" || keep.status !== "approved" || keep.banned) {
      throw new Error("--keep must be the email of an approved, unlocked admin. Nothing was changed.");
    }

    const changed = await tx
      .update(auth_user)
      .set({ status: "disabled", banned: true, banReason: POST_REBUILD_BAN_REASON, banExpires: null, updatedAt: new Date() })
      .where(and(ne(auth_user.id, keep.id), or(ne(auth_user.status, "disabled"), eq(auth_user.banned, false))))
      .returning({ id: auth_user.id, email: auth_user.email });
    const revoked = await tx.delete(auth_session).where(ne(auth_session.userId, keep.id)).returning({ id: auth_session.id });

    for (const u of changed) {
      await tx.insert(userAudit).values({
        actorKind: "script",
        actorUserId: null,
        action: "post_rebuild_disable",
        targetUserId: u.id,
        targetLabel: u.email,
        detail: { script: "post-rebuild" },
      });
    }
    const [meta] = await tx
      .update(appMeta)
      .set({ dataVersion: sql`${appMeta.dataVersion} + 1` })
      .where(eq(appMeta.id, 1))
      .returning({ dataVersion: appMeta.dataVersion });
    if (!meta) throw new Error("gtm.app_meta has no row; run the migrations first.");
    await tx.insert(userAudit).values({
      actorKind: "script",
      actorUserId: null,
      action: "post_rebuild",
      targetUserId: keep.id,
      targetLabel: email,
      detail: { script: "post-rebuild", disabled: changed.length, sessionsRevoked: revoked.length, dataVersion: meta.dataVersion },
    });
    const failuresCleared = await clearFailures(tx, email, hashKey);
    return { keptUserId: keep.id, disabled: changed.length, sessionsRevoked: revoked.length, dataVersion: meta.dataVersion, failuresCleared };
  });
}
