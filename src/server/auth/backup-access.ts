import "server-only";
import { sql } from "drizzle-orm";
import { type Db, getDb } from "@/server/db/client";
import type { AuditEntry, BackupAccessDeps, RateLimit } from "@/server/backup/access";
import { blobPresignGet, blobStore } from "@/server/backup/store";

// Database side of POST /api/backup/access (src/server/backup/access.ts), as gtm_app:
// - the per-IP limit and the used signatures live in gtm.auth_rate_limit, next to Better Auth's own
//   counters (keys `backup-access:ip:<keyed hash>` / `backup-access:sig:<sha256 of the MAC>`, never a raw IP);
//   the daily cron deletes rows older than an hour, which outlasts both windows (10 min, ±120 s);
// - each successful call writes a user_audit row (actor `script`): the operation, the pathname or
//   the count, and the keyed IP hash; nothing secret.

type Store = Pick<BackupAccessDeps, "limit" | "firstUse" | "audit">;

/** `db` is called only when a request gets that far (a 503 for a missing key never opens the database). */
export function backupAccessStore(db: () => Db): Store {
  return {
    async limit(bucket: string, rate: RateLimit, nowMs: number) {
      const windowStart = nowMs - rate.windowMs;
      const { rows } = await db().execute<{ count: number }>(sql`
        INSERT INTO gtm.auth_rate_limit AS r (key, count, last_request) VALUES (${bucket}, 1, ${nowMs})
        ON CONFLICT (key) DO UPDATE SET
          count = CASE WHEN r.last_request <= ${windowStart} THEN 1 ELSE r.count + 1 END,
          last_request = CASE WHEN r.last_request <= ${windowStart} THEN ${nowMs} ELSE r.last_request END
        RETURNING count`);
      return rows[0]!.count <= rate.max;
    },
    async firstUse(replayId: string, nowMs: number) {
      const { rows } = await db().execute(sql`
        INSERT INTO gtm.auth_rate_limit (key, count, last_request) VALUES (${`backup-access:sig:${replayId}`}, 1, ${nowMs})
        ON CONFLICT (key) DO NOTHING
        RETURNING 1 AS inserted`);
      return rows.length === 1;
    },
    async audit(entry: AuditEntry) {
      const label = entry.op === "get" ? entry.pathname : `${entry.count} backup(s)`;
      await db().execute(sql`
        INSERT INTO gtm.user_audit (actor_kind, action, target_label, detail)
        VALUES ('script', ${`backup_access_${entry.op}`}, ${label}, ${JSON.stringify(entry)}::jsonb)`);
    },
  };
}

/** The route's dependencies: the private store by OIDC, presigned GETs, and the app database (opened lazily). */
export function backupAccessDeps(key: string | undefined): BackupAccessDeps {
  return { key, store: blobStore(), presign: blobPresignGet, ...backupAccessStore(getDb) };
}
