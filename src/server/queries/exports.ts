// Export page reads (PLAN M6, Pen frame "Export"), admin only: what "Everything"
// holds, the review rows the recovery file carries, and the latest exports
// (user_audit rows written by services/export-model recordExport: who, when,
// kind, scope and counts — never a value).
import "server-only";
import { sql } from "drizzle-orm";
import { assertAdmin, type ReadCtx } from "./context";

export type ExportOverview = { accounts: number; prospects: number; deals: number; reviewsPending: number; reviewsDecided: number };
export type ExportLogRow = { id: string; at: Date; who: string; kind: "data" | "recovery"; label: string | null };

export async function exportOverview(ctx: ReadCtx): Promise<ExportOverview> {
  assertAdmin(ctx);
  const { rows } = await ctx.db.execute<ExportOverview>(sql`SELECT
    (SELECT count(*)::int FROM gtm.accounts) AS accounts,
    (SELECT count(*)::int FROM gtm.prospects) AS prospects,
    (SELECT count(*)::int FROM gtm.deals) AS deals,
    (SELECT count(*)::int FROM gtm.merge_reviews WHERE decision = 'pending') AS "reviewsPending",
    (SELECT count(*)::int FROM gtm.merge_reviews WHERE decision IN ('yes', 'no')) AS "reviewsDecided"`);
  return rows[0]!;
}

export async function recentExports(ctx: ReadCtx, limit = 5): Promise<ExportLogRow[]> {
  assertAdmin(ctx);
  const { rows } = await ctx.db.execute<ExportLogRow>(sql`
    SELECT a.id, a.created_at AS at, coalesce(u.name, 'Deleted user') AS who,
      CASE a.action WHEN 'export_recovery' THEN 'recovery' ELSE 'data' END AS kind, a.target_label AS label
    FROM gtm.user_audit a LEFT JOIN gtm.auth_user u ON u.id = a.actor_user_id
    WHERE a.action IN ('export_data', 'export_recovery')
    ORDER BY a.created_at DESC, a.id LIMIT ${Math.min(Math.max(limit, 1), 50)}`);
  return rows;
}
