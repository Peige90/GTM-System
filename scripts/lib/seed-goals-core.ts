// Draft goals of SPEC §3.8 (PLAN §3.3 goals): Calls 5 and Qualified leads 3 per
// month, Revenue 2027 = 350K USD ramping from 0 in January to 50K in December,
// Pipeline 1,000,000 USD. All rows are drafts (is_draft). Idempotent: a row that
// exists (seeded earlier or edited by an admin) is never changed.
import type { Pool, PoolClient } from "pg";

export const DRAFT_YEAR = 2027;
export const DRAFT_CALLS_PER_MONTH = 5;
export const DRAFT_QL_PER_MONTH = 3;
/** Monthly revenue targets in USD, January..December (SPEC §3.8). Sum 350,000. */
export const DRAFT_REVENUE: readonly number[] = [0, 10_000, 15_000, 20_000, 25_000, 30_000, 35_000, 35_000, 40_000, 45_000, 45_000, 50_000];
export const DRAFT_PIPELINE = 1_000_000;

export type GoalRow = { period: string; metric: "calls" | "qualified_leads" | "revenue" | "pipeline"; target: number };

export function draftGoals(year: number = DRAFT_YEAR): GoalRow[] {
  const rows: GoalRow[] = [];
  for (let m = 1; m <= 12; m++) {
    const period = `${year}-${String(m).padStart(2, "0")}`;
    rows.push({ period, metric: "calls", target: DRAFT_CALLS_PER_MONTH });
    rows.push({ period, metric: "qualified_leads", target: DRAFT_QL_PER_MONTH });
    rows.push({ period, metric: "revenue", target: DRAFT_REVENUE[m - 1]! });
  }
  rows.push({ period: String(year), metric: "pipeline", target: DRAFT_PIPELINE });
  return rows;
}

/** Inserts the missing draft rows in one statement; returns how many were inserted. */
export async function seedGoals(db: Pool | PoolClient, year: number = DRAFT_YEAR): Promise<{ inserted: number; total: number }> {
  const rows = draftGoals(year);
  const { rowCount } = await db.query(
    `INSERT INTO gtm.goals (period, metric, target, is_draft)
     SELECT period, metric, target, true FROM unnest($1::text[], $2::text[], $3::numeric[]) AS t(period, metric, target)
     ON CONFLICT (period, metric) DO NOTHING`,
    [rows.map((r) => r.period), rows.map((r) => r.metric), rows.map((r) => r.target)],
  );
  return { inserted: rowCount ?? 0, total: rows.length };
}
