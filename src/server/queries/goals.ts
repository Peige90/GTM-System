// Goals (PLAN M4 queries/goals.ts, SPEC §3.2-0, §3.8, AC-23). Not affected by
// the dashboard filter or campaign. Calls = prospects whose first Meeting (in
// the whole history, rank rules of reach.ts) falls in the month; Qualified
// leads = prospects whose first Qualified Lead falls in the month, listed as
// "Company · Person". Migration baselines and import-raised statuses never
// count (reach.ts). An admin's actual_override wins over the count.
import "server-only";
import { sql } from "drizzle-orm";
import { monthBounds, monthOf } from "../../domain/time";
import { assertAdmin, type ReadCtx } from "./context";
import { REACH, reachRelation } from "./reach";

type GoalRow = { period: string; metric: string; target: string; actualOverride: string | null; isDraft: boolean };

export type GoalCell = {
  target: number | null;
  /** The counted (or entered) value; null when nothing was entered for a manual metric. */
  actual: number | null;
  auto: number | null;
  overridden: boolean;
  isDraft: boolean;
};

export type QlPair = { accountId: string; prospectId: string; company: string | null; person: string | null; at: Date };
export type UnlinkedQl = { accountId: string; company: string | null; at: Date };

export type GoalProgress = {
  month: string;
  calls: GoalCell;
  qualifiedLeads: GoalCell & { pairs: QlPair[] };
  /** Accounts whose own status first reached QL this month while no prospect of theirs has reached it: not counted, warned. */
  unlinkedQl: UnlinkedQl[];
  /** Year to date: sum of entered actuals up to this month / the year's total target. */
  revenue: GoalCell & { year: string };
  /** Target of this year; actual = the last value an admin entered, this year or before (`enteredFor`). */
  pipeline: GoalCell & { enteredFor: string | null };
};

/** Years the Goals page can show. */
export const GOAL_YEARS = { min: 2020, max: 2100 } as const;
export const isGoalYear = (y: string) => /^\d{4}$/.test(y) && +y >= GOAL_YEARS.min && +y <= GOAL_YEARS.max;

const num = (v: string | null | undefined) => (v === null || v === undefined ? null : Number(v));

async function goalRows(ctx: ReadCtx, where: ReturnType<typeof sql>): Promise<GoalRow[]> {
  const { rows } = await ctx.db.execute<GoalRow>(sql`
    SELECT period, metric, target::text AS target, actual_override::text AS "actualOverride", is_draft AS "isDraft"
    FROM gtm.goals WHERE ${where}`);
  return rows;
}

function cell(row: GoalRow | undefined, auto: number | null): GoalCell {
  const override = num(row?.actualOverride);
  return {
    target: num(row?.target),
    actual: override ?? auto,
    auto,
    overridden: override !== null,
    // No row: there is no target to call a draft.
    isDraft: row?.isDraft ?? false,
  };
}

/** First reach of `k` by prospects, per month (`YYYY-MM` in APP_TIMEZONE), between two instants. */
async function prospectReachByMonth(ctx: ReadCtx, k: number, start: Date, end: Date): Promise<Map<string, number>> {
  const { rows } = await ctx.db.execute<{ month: string; n: number }>(sql`
    SELECT to_char(r.at AT TIME ZONE ${ctx.tz}, 'YYYY-MM') AS month, count(*)::int AS n
    FROM (${reachRelation()}) r JOIN gtm.prospects p ON p.id = r.member
    WHERE r.k = ${k} AND r.counted AND r.at >= ${start} AND r.at < ${end}
    GROUP BY 1`);
  return new Map(rows.map((r) => [r.month, r.n]));
}

/**
 * Accounts whose own first Qualified Lead falls in [start, end) while none of
 * their prospects had reached Qualified Lead by the end of that same month.
 * By history, not by current status: lowering the prospect later does not
 * bring the warning back.
 */
async function unlinkedQl(ctx: ReadCtx, start: Date, end: Date): Promise<UnlinkedQl[]> {
  const { rows } = await ctx.db.execute<UnlinkedQl>(sql`
    WITH reach AS MATERIALIZED (${reachRelation()})
    SELECT a.id AS "accountId", a.company, r.at
    FROM reach r JOIN gtm.accounts a ON a.id = r.member
    WHERE r.k = ${REACH.ql} AND r.counted AND r.at >= ${start} AND r.at < ${end}
      AND NOT EXISTS (
        SELECT 1 FROM gtm.prospects p JOIN reach pr ON pr.member = p.id AND pr.k = ${REACH.ql}
        WHERE p.account_id = a.id
          AND pr.at < ((date_trunc('month', r.at AT TIME ZONE ${ctx.tz}) + interval '1 month') AT TIME ZONE ${ctx.tz}))
    ORDER BY r.at, a.id`);
  return rows;
}

export async function goalProgress(ctx: ReadCtx): Promise<GoalProgress> {
  const month = monthOf(ctx.today);
  const year = month.slice(0, 4);
  const { start, end } = monthBounds(month, ctx.tz);
  const [monthRows, revenueRows, pipelineRows, calls, pairs, unlinked] = await Promise.all([
    goalRows(ctx, sql`period = ${month}`),
    goalRows(ctx, sql`metric = 'revenue' AND period LIKE ${`${year}-%`}`),
    goalRows(ctx, sql`metric = 'pipeline' AND period <= ${year} ORDER BY period DESC`),
    prospectReachByMonth(ctx, REACH.meeting, start, end),
    ctx.db.execute<QlPair>(sql`
      SELECT p.account_id AS "accountId", p.id AS "prospectId", a.company, p.full_name AS person, r.at
      FROM (${reachRelation()}) r JOIN gtm.prospects p ON p.id = r.member JOIN gtm.accounts a ON a.id = p.account_id
      WHERE r.k = ${REACH.ql} AND r.counted AND r.at >= ${start} AND r.at < ${end}
      ORDER BY r.at, p.id`),
    unlinkedQl(ctx, start, end),
  ]);
  const byMetric = (m: string) => monthRows.find((r) => r.metric === m);
  const revenueTarget = revenueRows.length ? revenueRows.reduce((s, r) => s + Number(r.target), 0) : null;
  const entered = revenueRows.filter((r) => r.period <= month && r.actualOverride !== null);
  const lastEntered = pipelineRows.find((r) => r.actualOverride !== null);
  return {
    month,
    calls: cell(byMetric("calls"), calls.get(month) ?? 0),
    qualifiedLeads: { ...cell(byMetric("qualified_leads"), pairs.rows.length), pairs: pairs.rows },
    unlinkedQl: unlinked,
    revenue: {
      year,
      target: revenueTarget,
      actual: entered.length ? entered.reduce((s, r) => s + Number(r.actualOverride), 0) : null,
      auto: null,
      overridden: entered.length > 0,
      isDraft: revenueRows.some((r) => r.isDraft),
    },
    pipeline: {
      ...cell(pipelineRows.find((r) => r.period === year), null),
      actual: num(lastEntered?.actualOverride),
      overridden: lastEntered !== undefined,
      enteredFor: lastEntered?.period ?? null,
    },
  };
}

export type GoalTableRow = { month: string; calls: GoalCell; qualifiedLeads: GoalCell; revenue: GoalCell };
export type GoalTable = {
  year: string;
  months: GoalTableRow[];
  totals: { calls: { target: number; actual: number }; qualifiedLeads: { target: number; actual: number }; revenue: { target: number; actual: number | null } };
  pipeline: GoalCell & { period: string };
  history: { period: string; metric: string; field: string; oldValue: string | null; newValue: string | null; actor: string; at: Date }[];
  unlinkedQl: UnlinkedQl[];
};

/** Goals page (admin only): 12 months × Calls, Qualified leads, Revenue, the Pipeline row and the edit history. */
export async function goalTable(ctx: ReadCtx, year: string): Promise<GoalTable> {
  assertAdmin(ctx);
  if (!isGoalYear(year)) throw new Error(`year must be ${GOAL_YEARS.min} to ${GOAL_YEARS.max}`);
  const { start } = monthBounds(`${year}-01`, ctx.tz);
  const { end } = monthBounds(`${year}-12`, ctx.tz);
  const [rows, pipe, calls, ql, history, unlinked] = await Promise.all([
    goalRows(ctx, sql`period LIKE ${`${year}-%`}`),
    goalRows(ctx, sql`metric = 'pipeline' AND period = ${year}`),
    prospectReachByMonth(ctx, REACH.meeting, start, end),
    prospectReachByMonth(ctx, REACH.ql, start, end),
    ctx.db.execute<GoalTable["history"][number]>(sql`
      SELECT g.period, g.metric, g.field, g.old_value AS "oldValue", g.new_value AS "newValue",
        coalesce(u.name, CASE WHEN g.actor_user_id IS NULL THEN 'System' ELSE 'Deleted user' END) AS actor, g.created_at AS at
      FROM gtm.goal_audit g LEFT JOIN gtm.auth_user u ON u.id = g.actor_user_id
      WHERE g.period LIKE ${`${year}%`} ORDER BY g.created_at DESC, g.id LIMIT 50`),
    unlinkedQl(ctx, start, end),
  ]);
  const months: GoalTableRow[] = [];
  const currentMonth = monthOf(ctx.today);
  for (let m = 1; m <= 12; m++) {
    const month = `${year}-${String(m).padStart(2, "0")}`;
    const row = (metric: string) => rows.find((r) => r.period === month && r.metric === metric);
    const future = month > currentMonth;
    months.push({
      month,
      calls: cell(row("calls"), future ? null : (calls.get(month) ?? 0)),
      qualifiedLeads: cell(row("qualified_leads"), future ? null : (ql.get(month) ?? 0)),
      revenue: cell(row("revenue"), null),
    });
  }
  const sum = (pick: (r: GoalTableRow) => number | null) => months.reduce((s, r) => s + (pick(r) ?? 0), 0);
  const p = pipe[0];
  return {
    year,
    months,
    totals: {
      calls: { target: sum((r) => r.calls.target), actual: sum((r) => r.calls.actual) },
      qualifiedLeads: { target: sum((r) => r.qualifiedLeads.target), actual: sum((r) => r.qualifiedLeads.actual) },
      revenue: { target: sum((r) => r.revenue.target), actual: months.some((r) => r.revenue.actual !== null) ? sum((r) => r.revenue.actual) : null },
    },
    pipeline: { ...cell(p, null), period: year },
    history: history.rows,
    unlinkedQl: unlinked,
  };
}
