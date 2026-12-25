// Dashboard queries (PLAN M4 queries/dashboard.ts, SPEC §3.2). Each number
// returns its drill-down filter; the number is computed with the same
// buildAccountWhere / buildProspectWhere as the list it opens.
//
// The campaign selector (SPEC §3.2 "Chọn campaign") narrows every section but
// the goals strip to records in the selected campaign(s): the predicate is
// `campaignResult: { tagId: selection, metric: "inCampaign" }`. "All" applies
// no campaign restriction. The filter bar (tags, country/region, industry,
// business line) is applied as the list fields of the same names.
import "server-only";
import { sql } from "drizzle-orm";
import {
  AccountFilter,
  ProspectFilter,
  TodoQuery,
  type AccountFilterInput,
  type DashboardFilter,
  type ProspectFilterInput,
  type TodoQuery as TodoQueryT,
} from "../../domain/filters";
import { daysBetween, windowStart } from "../../domain/time";
import { NONE, OUTCOMES, STATUSES, type Outcome, type Status } from "../../domain/vocab";
import { countAccounts, type TagRef } from "./accounts";
import type { CampaignSelection } from "./campaign-sql";
import { filterBarFields, runningCampaigns, type Campaign } from "./campaigns";
import { assertAdmin, type ReadCtx } from "./context";
import { countProspects } from "./prospects";
import { textKey } from "./sql";
import { buildAccountWhere, buildProspectWhere } from "./where";

export type Drill<F> = { count: number; filter: F };
export type AccountDrill = Drill<AccountFilterInput>;
export type ProspectDrill = Drill<ProspectFilterInput>;

export const RESEARCH_DAYS = 30;

export type DashboardScope = {
  /** The campaign selection after defaults: `running` falls back to `all` when nothing runs today. */
  selection: CampaignSelection;
  running: Campaign[];
  account: AccountFilterInput;
  prospect: ProspectFilterInput;
};

/** Resolves the selector and the filter bar into the base filters of both modes. */
export async function dashboardScope(ctx: ReadCtx, df: DashboardFilter): Promise<DashboardScope> {
  const running = await runningCampaigns(ctx);
  const selection: CampaignSelection = df.campaign === "running" && running.length === 0 ? "all" : df.campaign;
  const fields = filterBarFields(df);
  const campaign = selection === "all" ? {} : { campaignResult: { tagId: selection, metric: "inCampaign" as const } };
  return { selection, running, account: { ...fields, ...campaign }, prospect: { ...fields, ...campaign } };
}

async function accountDrill(ctx: ReadCtx, filter: AccountFilterInput): Promise<AccountDrill> {
  return { count: await countAccounts(ctx, filter), filter };
}
async function prospectDrill(ctx: ReadCtx, filter: ProspectFilterInput): Promise<ProspectDrill> {
  return { count: await countProspects(ctx, filter), filter };
}

export type ActionQueue = {
  overdue: { accounts: AccountDrill; prospects: ProspectDrill };
  dueToday: { accounts: AccountDrill; prospects: ProspectDrill };
  followUp: { accounts: AccountDrill; prospects: ProspectDrill };
  /** Accounts with research in the last 30 days, still at Target (one number). */
  newResearch: { accounts: AccountDrill };
};

/** Action required today (SPEC §3.2a, AC-22). */
export async function actionQueue(ctx: ReadCtx, scope: DashboardScope): Promise<ActionQueue> {
  const a = scope.account;
  const p = scope.prospect;
  const [oa, op, da, dp, fa, fp, ra] = await Promise.all([
    accountDrill(ctx, { ...a, overdue: true }),
    prospectDrill(ctx, { ...p, overdue: true }),
    accountDrill(ctx, { ...a, dueToday: true }),
    prospectDrill(ctx, { ...p, dueToday: true }),
    accountDrill(ctx, { ...a, followUp: true }),
    prospectDrill(ctx, { ...p, followUp: true }),
    accountDrill(ctx, { ...a, researchWithinDays: RESEARCH_DAYS, status: ["Target"] }),
  ]);
  return {
    overdue: { accounts: oa, prospects: op },
    dueToday: { accounts: da, prospects: dp },
    followUp: { accounts: fa, prospects: fp },
    newResearch: { accounts: ra },
  };
}

export type ResearchItem = {
  eventId: string;
  accountId: string;
  company: string | null;
  sourceLabel: string;
  at: Date;
  excerpt: string;
};

export type ResearchSignals = {
  total: AccountDrill;
  stillTarget: AccountDrill;
  byTag: { tag: TagRef; drill: AccountDrill }[];
  byCountry: { country: string | null; drill: AccountDrill }[];
  latest: ResearchItem[];
};

/** First sentence of the first paragraph of a research body, as plain text (labels and markdown markers dropped). */
export function excerpt(body: string, max = 160): string {
  const plain = (body.trim().split(/\n\s*\n/)[0] ?? "")
    .replace(/\*\*[^*]{1,60}:\*\*\s*/g, "")
    .replace(/[*_`#>[\]]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  const m = /^(.+?[.!?])(\s|$)/.exec(plain);
  const first = m ? m[1]! : plain;
  return first.length > max ? `${first.slice(0, max - 1)}…` : first;
}

/** Research mới (30 ngày) (SPEC §3.2c). Breakdowns stay inside the filter bar's tags / countries, so each drill-down is exact. */
export async function researchSignals(ctx: ReadCtx, scope: DashboardScope, days = RESEARCH_DAYS): Promise<ResearchSignals> {
  const base: AccountFilterInput = { ...scope.account, researchWithinDays: days };
  const f = AccountFilter.parse(base);
  const where = buildAccountWhere(f, ctx);
  const tagIds = f.tags.filter((t) => t !== NONE);
  const tagLimit = f.tags.length ? (tagIds.length ? sql`AND t.id IN (${sql.join(tagIds.map((t) => sql`${t}`), sql`, `)})` : sql`AND FALSE`) : sql``;
  const since = windowStart(ctx.today, days, ctx.tz);
  const [total, stillTarget, tags, countries, latest] = await Promise.all([
    accountDrill(ctx, base),
    accountDrill(ctx, { ...base, status: ["Target"] }),
    ctx.db.execute<{ id: string; name: string; n: number }>(sql`
      SELECT t.id, t.name, count(*)::int AS n FROM gtm.campaign_tags t JOIN gtm.accounts a ON (
        EXISTS (SELECT 1 FROM gtm.account_tags x WHERE x.account_id = a.id AND x.tag_id = t.id)
        OR EXISTS (SELECT 1 FROM gtm.prospect_tags y JOIN gtm.prospects yp ON yp.id = y.prospect_id WHERE yp.account_id = a.id AND y.tag_id = t.id))
      WHERE ${where} ${tagLimit}
      GROUP BY t.id, t.name ORDER BY n DESC, lower(t.name), t.id LIMIT 5`),
    ctx.db.execute<{ country: string | null; n: number }>(sql`
      SELECT nullif(${textKey(sql`a.country`)}, '') AS country, count(*)::int AS n
      FROM gtm.accounts a WHERE ${where} GROUP BY 1 ORDER BY n DESC, 1 NULLS LAST LIMIT 5`),
    ctx.db.execute<{ eventId: string; accountId: string; company: string | null; sourceLabel: string; at: Date; body: string }>(sql`
      SELECT e.id AS "eventId", e.account_id AS "accountId", a.company,
        coalesce((SELECT rs.source_label FROM gtm.research_sources rs WHERE rs.event_id = e.id ORDER BY rs.observed_at DESC LIMIT 1), e.source_label) AS "sourceLabel",
        greatest(e.created_at, coalesce((SELECT max(rs.observed_at) FROM gtm.research_sources rs WHERE rs.event_id = e.id), e.created_at)) AS at,
        e.payload->>'body' AS body
      FROM gtm.timeline_events e JOIN gtm.accounts a ON a.id = e.account_id
      WHERE e.type = 'research' AND e.deleted_at IS NULL AND e.superseded_by IS NULL AND ${where}
        AND (e.created_at >= ${since} OR EXISTS (SELECT 1 FROM gtm.research_sources rs WHERE rs.event_id = e.id AND rs.observed_at >= ${since}))
      ORDER BY at DESC, e.id LIMIT 5`),
  ]);
  return {
    total,
    stillTarget,
    byTag: tags.rows.map((r) => ({ tag: { id: r.id, name: r.name }, drill: { count: r.n, filter: { ...base, tags: [r.id] } } })),
    byCountry: countries.rows.map((r) => ({ country: r.country, drill: { count: r.n, filter: { ...base, country: [r.country ?? NONE] } } })),
    latest: latest.rows.map((r) => ({ eventId: r.eventId, accountId: r.accountId, company: r.company, sourceLabel: r.sourceLabel, at: r.at, excerpt: excerpt(r.body ?? "") })),
  };
}

export type Funnel = {
  /** Accounts in scope (campaign + filter bar). */
  total: AccountDrill;
  /** Every account, for "612 of 3,407". */
  all: number;
  byStatus: { status: Status; drill: AccountDrill }[];
  byOutcome: { outcome: Outcome; drill: AccountDrill }[];
};

/** Accounts by status + outcome breakdown (SPEC §3.2d). */
export async function funnel(ctx: ReadCtx, scope: DashboardScope): Promise<Funnel> {
  const base = scope.account;
  const where = buildAccountWhere(AccountFilter.parse(base), ctx);
  const [total, all, s, o] = await Promise.all([
    accountDrill(ctx, base),
    countAccounts(ctx, {}),
    ctx.db.execute<{ k: string; n: number }>(sql`SELECT a.status AS k, count(*)::int AS n FROM gtm.accounts a WHERE ${where} GROUP BY 1`),
    ctx.db.execute<{ k: string | null; n: number }>(sql`SELECT a.outcome AS k, count(*)::int AS n FROM gtm.accounts a WHERE ${where} GROUP BY 1`),
  ]);
  const sm = new Map(s.rows.map((r) => [r.k, r.n]));
  const om = new Map(o.rows.map((r) => [r.k, r.n]));
  return {
    total,
    all,
    byStatus: STATUSES.map((st) => ({ status: st, drill: { count: sm.get(st) ?? 0, filter: { ...base, status: [st] } } })),
    byOutcome: OUTCOMES.map((oc) => ({ outcome: oc, drill: { count: om.get(oc) ?? 0, filter: { ...base, outcome: [oc] } } })),
  };
}

export type Dormant = {
  total: AccountDrill;
  buckets: { bucket: "90-180" | "180+" | typeof NONE; drill: AccountDrill }[];
};

/** Dormant (SPEC §3.2e): Outreach or higher, outcome not closed, last touch > 90 days ago or empty. */
export async function dormant(ctx: ReadCtx, scope: DashboardScope): Promise<Dormant> {
  const base: AccountFilterInput = { ...scope.account, dormant: true };
  const buckets = ["90-180", "180+", NONE] as const;
  const [total, ...parts] = await Promise.all([accountDrill(ctx, base), ...buckets.map((b) => accountDrill(ctx, { ...base, lastTouchBucket: b }))]);
  return { total: total!, buckets: buckets.map((bucket, i) => ({ bucket, drill: parts[i]! })) };
}

export type TodoRow = {
  kind: "account" | "prospect";
  id: string;
  accountId: string;
  /** Company (account rows) or the person's name (prospect rows). */
  name: string | null;
  /** Title + company (prospects), country (accounts). */
  detail: string | null;
  country: string | null;
  status: string;
  nextAction: string | null;
  nextActionDue: string | null;
  lastTouch: string | null;
  tags: TagRef[];
  /** 0 overdue, 1 due today, 2 follow-up (Meeting/QL untouched 31–90 days). */
  priority: 0 | 1 | 2;
  /** "3 days overdue", "Due today", "62 days". */
  label: string;
};

export type Todo = {
  rows: TodoRow[];
  counts: { all: number; account: number; prospect: number };
  /** The full lists behind the two counts. */
  drill: { accounts: AccountDrill; prospects: ProspectDrill };
};

/** Rows shown on the dashboard; the rest is one click away in the lists. */
export const TODO_LIMIT = 8;

/** Follow up now (SPEC §3.2b): account rows use the rolled-up status and last touch. */
export async function todo(ctx: ReadCtx, scope: DashboardScope, query: Partial<TodoQueryT> = {}): Promise<Todo> {
  const q = TodoQuery.parse(query);
  const aWhere = buildAccountWhere(AccountFilter.parse({ ...scope.account, todo: true }), ctx);
  const pWhere = buildProspectWhere(ProspectFilter.parse({ ...scope.prospect, todo: true }), ctx);
  const prio = (t: string) => {
    const s = sql.raw(t);
    return sql`CASE WHEN ${s}.next_action_due < ${ctx.today}::date THEN 0 WHEN ${s}.next_action_due = ${ctx.today}::date THEN 1 ELSE 2 END`;
  };
  const accounts = sql`
    SELECT 'account' AS kind, a.id, a.id AS "accountId", a.company AS name, a.country AS detail, a.country, a.status,
      a.next_action AS "nextAction", a.next_action_due::text AS "nextActionDue", a.last_touch::text AS "lastTouch", ${prio("a")} AS priority
    FROM gtm.accounts a WHERE ${aWhere}`;
  const prospects = sql`
    SELECT 'prospect' AS kind, p.id, p.account_id AS "accountId", p.full_name AS name,
      concat_ws(' · ', p.title, pa.company) AS detail, pa.country, p.status,
      p.next_action AS "nextAction", p.next_action_due::text AS "nextActionDue", p.last_touch::text AS "lastTouch", ${prio("p")} AS priority
    FROM gtm.prospects p JOIN gtm.accounts pa ON pa.id = p.account_id WHERE ${pWhere}`;
  const union = q.kind === "account" ? accounts : q.kind === "prospect" ? prospects : sql`${accounts} UNION ALL ${prospects}`;
  const d = sql.raw(q.dir === "asc" ? "ASC" : "DESC");
  const order =
    q.sort === "priority"
      ? sql`priority ${d}, CASE WHEN priority = 0 THEN "nextActionDue" END ${d}, "lastTouch" ${d} NULLS LAST, lower(name), id`
      : q.sort === "lastTouch"
        ? sql`"lastTouch" ${d} NULLS LAST, lower(name), id`
        : sql`lower(name) ${d} NULLS LAST, id`;
  const [rows, counts] = await Promise.all([
    ctx.db.execute<Omit<TodoRow, "tags" | "label">>(sql`SELECT * FROM (${union}) u ORDER BY ${order} LIMIT ${TODO_LIMIT}`),
    ctx.db.execute<{ account: number; prospect: number }>(sql`
      SELECT (SELECT count(*)::int FROM (${accounts}) x) AS account, (SELECT count(*)::int FROM (${prospects}) y) AS prospect`),
  ]);
  const tagRows = await tagsOfTodo(ctx, rows.rows);
  const label = (r: Omit<TodoRow, "tags" | "label">) => {
    if (r.priority === 0) {
      const n = daysBetween(r.nextActionDue!, ctx.today);
      return `${n} ${n === 1 ? "day" : "days"} overdue`;
    }
    if (r.priority === 1) return "Due today";
    return r.lastTouch ? `${daysBetween(r.lastTouch, ctx.today)} days` : "No last touch";
  };
  const c = counts.rows[0]!;
  return {
    rows: rows.rows.map((r) => ({ ...r, priority: Number(r.priority) as 0 | 1 | 2, tags: tagRows.get(`${r.kind}:${r.id}`) ?? [], label: label(r) })),
    counts: { account: c.account, prospect: c.prospect, all: c.account + c.prospect },
    drill: {
      accounts: { count: c.account, filter: { ...scope.account, todo: true } },
      prospects: { count: c.prospect, filter: { ...scope.prospect, todo: true } },
    },
  };
}

async function tagsOfTodo(ctx: ReadCtx, rows: { kind: string; id: string }[]): Promise<Map<string, TagRef[]>> {
  const out = new Map<string, TagRef[]>();
  const acc = rows.filter((r) => r.kind === "account").map((r) => r.id);
  const pro = rows.filter((r) => r.kind === "prospect").map((r) => r.id);
  const ids = (xs: string[]) => sql.join(xs.map((x) => sql`${x}`), sql`, `);
  const parts = [];
  if (acc.length) parts.push(sql`SELECT 'account' AS kind, x.account_id AS rid, t.id, t.name FROM gtm.account_tags x JOIN gtm.campaign_tags t ON t.id = x.tag_id WHERE x.account_id IN (${ids(acc)})`);
  if (pro.length) parts.push(sql`SELECT 'prospect' AS kind, y.prospect_id AS rid, t.id, t.name FROM gtm.prospect_tags y JOIN gtm.campaign_tags t ON t.id = y.tag_id WHERE y.prospect_id IN (${ids(pro)})`);
  if (!parts.length) return out;
  const { rows: tags } = await ctx.db.execute<{ kind: string; rid: string; id: string; name: string }>(sql`${sql.join(parts, sql` UNION ALL `)} ORDER BY name`);
  for (const t of tags) out.set(`${t.kind}:${t.rid}`, [...(out.get(`${t.kind}:${t.rid}`) ?? []), { id: t.id, name: t.name }]);
  return out;
}

export type DataHealth = {
  noProspects: AccountDrill;
  missingSizeBand: AccountDrill;
  missingIndustry: AccountDrill;
  pendingReviews: number;
  byDataFlag: { flag: string; drill: AccountDrill }[];
};

/** Data health for the Review & data page (SPEC §3.6, AC-9). Admin only. */
export async function dataHealth(ctx: ReadCtx): Promise<DataHealth> {
  assertAdmin(ctx);
  const [noProspects, missingSizeBand, missingIndustry, reviews, flags] = await Promise.all([
    accountDrill(ctx, { noProspects: true }),
    accountDrill(ctx, { sizeBand: [NONE] }),
    accountDrill(ctx, { missingIndustry: true }),
    ctx.db.execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM gtm.merge_reviews WHERE decision = 'pending'`),
    ctx.db.execute<{ flag: string; n: number }>(sql`
      SELECT ${textKey(sql`f`)} AS flag, count(DISTINCT a.id)::int AS n FROM gtm.accounts a, unnest(a.data_flags) AS f
      WHERE ${textKey(sql`f`)} <> '' GROUP BY 1 ORDER BY n DESC, 1`),
  ]);
  return {
    noProspects,
    missingSizeBand,
    missingIndustry,
    pendingReviews: reviews.rows[0]!.n,
    byDataFlag: flags.rows.map((r) => ({ flag: r.flag, drill: { count: r.n, filter: { dataFlag: r.flag } } })),
  };
}
