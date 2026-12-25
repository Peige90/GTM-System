// Users page reads (PLAN M4 queries/users.ts, SPEC §3.1, §3.3 "Users · Tất cả"). Admin only.
// "Last sign-in" is the newest session the user holds (Better Auth keeps no
// sign-in history; a signed-out or revoked user shows the time of their most
// recent remaining session, or nothing).
import "server-only";
import { sql, type SQL } from "drizzle-orm";
import { UsersQuery, type UsersQuery as UsersQueryT } from "../../domain/filters";
import { assertAdmin, type ReadCtx } from "./context";

export type UserRow = {
  id: string;
  name: string;
  email: string;
  role: "admin" | "viewer";
  status: "pending" | "approved" | "disabled";
  mustChangePassword: boolean;
  createdAt: Date;
  lastSignIn: Date | null;
};

export type AuditRow = {
  id: string;
  actorKind: "user" | "system" | "script";
  actorName: string;
  action: string;
  targetLabel: string | null;
  createdAt: Date;
};

const SORT: Record<UsersQueryT["sort"], SQL> = {
  name: sql`lower(u.name)`,
  role: sql`u.role`,
  status: sql`u.status`,
  lastSignIn: sql`"lastSignIn"`,
};

export async function listUsers(ctx: ReadCtx, query: Partial<UsersQueryT> = {}): Promise<UserRow[]> {
  assertAdmin(ctx);
  const q = UsersQuery.parse(query);
  const conds: SQL[] = [sql`TRUE`];
  if (q.role.length) conds.push(sql`u.role IN (${sql.join(q.role.map((r) => sql`${r}`), sql`, `)})`);
  if (q.status.length) conds.push(sql`u.status IN (${sql.join(q.status.map((s) => sql`${s}`), sql`, `)})`);
  const d = sql.raw(q.dir === "asc" ? "ASC" : "DESC");
  const { rows } = await ctx.db.execute<UserRow>(sql`
    SELECT * FROM (
      SELECT u.id, u.name, u.email, u.role, u.status, u.must_change_password AS "mustChangePassword", u.created_at AS "createdAt",
        (SELECT max(s.created_at) FROM gtm.auth_session s WHERE s.user_id = u.id) AS "lastSignIn"
      FROM gtm.auth_user u WHERE ${sql.join(conds, sql` AND `)}
    ) u
    ORDER BY ${SORT[q.sort]} ${d} NULLS LAST, lower(u.name), u.id`);
  return rows;
}

export async function pendingUserCount(ctx: ReadCtx): Promise<number> {
  assertAdmin(ctx);
  const { rows } = await ctx.db.execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM gtm.auth_user WHERE status = 'pending'`);
  return rows[0]!.n;
}

/** Latest user_audit rows (the Log tab). */
export async function recentUserAudit(ctx: ReadCtx, limit = 100): Promise<AuditRow[]> {
  assertAdmin(ctx);
  const { rows } = await ctx.db.execute<AuditRow>(sql`
    SELECT a.id, a.actor_kind AS "actorKind",
      CASE a.actor_kind WHEN 'system' THEN 'System' WHEN 'script' THEN 'Script on the Mac' ELSE coalesce(u.name, 'Deleted user') END AS "actorName",
      a.action, a.target_label AS "targetLabel", a.created_at AS "createdAt"
    FROM gtm.user_audit a LEFT JOIN gtm.auth_user u ON u.id = a.actor_user_id
    ORDER BY a.created_at DESC, a.id LIMIT ${Math.min(Math.max(limit, 1), 500)}`);
  return rows;
}
