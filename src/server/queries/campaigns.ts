// Campaigns (PLAN M4 queries/campaigns.ts, SPEC §3.2f, §3.9): the list of
// campaigns with their state, and campaignResults. Every number comes from
// resultsRelation (campaign-sql.ts), the same SQL as the `campaignResult`
// drill-down, so each cell equals the `total` of the list it opens.
import "server-only";
import { sql, type SQL } from "drizzle-orm";
import {
  AccountFilter,
  CampaignResultsQuery,
  ProspectFilter,
  type AccountFilterInput,
  type CampaignResultsQuery as CampaignResultsQueryT,
  type DashboardFilter,
  type ProspectFilterInput,
} from "../../domain/filters";
import { NONE } from "../../domain/vocab";
import { resultsRelation, runningCond, type CampaignMetric, type CampaignSelection } from "./campaign-sql";
import type { ReadCtx } from "./context";
import { buildAccountWhere, buildProspectWhere } from "./where";

export type CampaignState = "upcoming" | "running" | "done" | "legacy";

export type Campaign = {
  id: string;
  name: string;
  startDate: string | null;
  endDate: string | null;
  state: CampaignState;
};

export function campaignState(c: { startDate: string | null; endDate: string | null }, today: string): CampaignState {
  if (!c.startDate) return "legacy";
  if (c.startDate > today) return "upcoming";
  if (c.endDate && c.endDate < today) return "done";
  return "running";
}

/** Every campaign: dated ones by start date (newest first), then legacy tags by name. */
export async function listCampaigns(ctx: ReadCtx): Promise<Campaign[]> {
  const { rows } = await ctx.db.execute<{ id: string; name: string; startDate: string | null; endDate: string | null }>(sql`
    SELECT id, name, start_date::text AS "startDate", end_date::text AS "endDate" FROM gtm.campaign_tags
    ORDER BY start_date IS NULL, start_date DESC, lower(name), id`);
  return rows.map((r) => ({ ...r, state: campaignState(r, ctx.today) }));
}

/** Campaigns running today (the dashboard's default selection, AC-24). */
export async function runningCampaigns(ctx: ReadCtx): Promise<Campaign[]> {
  const { rows } = await ctx.db.execute<{ id: string; name: string; startDate: string | null; endDate: string | null }>(sql`
    SELECT t.id, t.name, t.start_date::text AS "startDate", t.end_date::text AS "endDate" FROM gtm.campaign_tags t
    WHERE ${runningCond(sql`t`, ctx.today)} ORDER BY t.start_date DESC, lower(t.name), t.id`);
  return rows.map((r) => ({ ...r, state: "running" as const }));
}

export const CAMPAIGN_METRIC_LIST: readonly CampaignMetric[] = ["inCampaign", "contacted", "meetings", "ql"];

export type CampaignResultRow = {
  /** Campaign id, or the country (`none` = empty) when dim = country, or `all`. */
  key: string;
  kind: "campaign" | "country" | "all";
  label: string;
  campaign: Campaign | null;
  legacy: boolean;
  inCampaign: number;
  contacted: number;
  meetings: number;
  ql: number;
  /** Share of contacted; null when nobody was contacted (UI shows "—"). */
  meetingRate: number | null;
  qlRate: number | null;
  /** Fewer than 20 contacted records in the chosen count mode. */
  smallSample: boolean;
  /** Drill-down filter of each number (Accounts or Prospects mode by `count`). */
  drill: Record<CampaignMetric, AccountFilterInput | ProspectFilterInput>;
};

export type CampaignResults = { count: "account" | "prospect"; dim: "campaign" | "country"; rows: CampaignResultRow[]; all: CampaignResultRow };

/** The dashboard filter bar as list-filter fields (Campaign tag, Country/Region, Industry, Business line). */
export function filterBarFields(f: Pick<DashboardFilter, "tags" | "country" | "region" | "industry" | "businessLine">) {
  return { tags: f.tags, country: f.country, region: f.region, industry: f.industry, businessLine: f.businessLine };
}

type Counts = { inCampaign: number; contacted: number; meetings: number; ql: number };

function rates(c: Counts) {
  return {
    meetingRate: c.contacted === 0 ? null : c.meetings / c.contacted,
    qlRate: c.contacted === 0 ? null : c.ql / c.contacted,
    smallSample: c.contacted < 20,
  };
}

const COUNT_COLUMNS = sql`
  count(DISTINCT cr.rec)::int AS "inCampaign",
  (count(DISTINCT cr.rec) FILTER (WHERE cr.contacted))::int AS contacted,
  (count(DISTINCT cr.rec) FILTER (WHERE cr.meetings))::int AS meetings,
  (count(DISTINCT cr.rec) FILTER (WHERE cr.ql))::int AS ql`;

/**
 * Campaign results (PLAN M4). `selection` is the dashboard's campaign selector:
 * it is the "All" row (distinct, never a sum of rows) and, for dim = country,
 * the campaign(s) whose windows are used. dim = campaign lists every campaign.
 * `bar` is the dashboard filter bar (applied to every number).
 */
export async function campaignResults(
  ctx: ReadCtx,
  input: Partial<CampaignResultsQueryT> & { selection: CampaignSelection },
  bar: Pick<DashboardFilter, "tags" | "country" | "region" | "industry" | "businessLine">,
): Promise<CampaignResults> {
  const q = CampaignResultsQuery.parse({ dim: input.dim, count: input.count, sort: input.sort, dir: input.dir });
  const fields = filterBarFields(bar);
  const isAccount = q.count === "account";
  const baseWhere = isAccount ? buildAccountWhere(AccountFilter.parse(fields), ctx) : buildProspectWhere(ProspectFilter.parse(fields), ctx);
  const from = (rel: SQL) =>
    isAccount
      ? sql`FROM (${rel}) cr JOIN gtm.accounts a ON a.id = cr.rec WHERE ${baseWhere}`
      : sql`FROM (${rel}) cr JOIN gtm.prospects p ON p.id = cr.rec JOIN gtm.accounts pa ON pa.id = p.account_id WHERE ${baseWhere}`;
  const drillOf = (extra: Record<string, unknown>, tagId: CampaignSelection) =>
    Object.fromEntries(
      CAMPAIGN_METRIC_LIST.map((metric) => [metric, { ...fields, ...extra, campaignResult: { tagId, metric } }]),
    ) as CampaignResultRow["drill"];

  const allCounts = (await ctx.db.execute<Counts>(sql`SELECT ${COUNT_COLUMNS} ${from(resultsRelation(q.count, input.selection, ctx))}`)).rows[0]!;
  const campaigns = await listCampaigns(ctx);
  const selected = input.selection === "all" || input.selection === "running" ? null : (campaigns.find((c) => c.id === input.selection) ?? null);
  const all: CampaignResultRow = {
    key: "all",
    kind: "all",
    label:
      input.selection === "all"
        ? "All campaigns (no double count)"
        : input.selection === "running"
          ? "All running campaigns (no double count)"
          : `${selected?.name ?? "Selected campaign"} (selected)`,
    campaign: selected,
    legacy: false,
    ...allCounts,
    ...rates(allCounts),
    drill: drillOf({}, input.selection),
  };

  let rows: CampaignResultRow[];
  if (q.dim === "campaign") {
    const { rows: counted } = await ctx.db.execute<Counts & { tag_id: string }>(
      sql`SELECT cr.tag_id, ${COUNT_COLUMNS} ${from(resultsRelation(q.count, "all", ctx))} GROUP BY cr.tag_id`,
    );
    const byTag = new Map(counted.map((r) => [r.tag_id, r]));
    rows = campaigns.map((c) => {
      const n = byTag.get(c.id) ?? { inCampaign: 0, contacted: 0, meetings: 0, ql: 0 };
      const counts = { inCampaign: n.inCampaign, contacted: n.contacted, meetings: n.meetings, ql: n.ql };
      return { key: c.id, kind: "campaign", label: c.name, campaign: c, legacy: c.state === "legacy", ...counts, ...rates(counts), drill: drillOf({}, c.id) };
    });
  } else {
    const country = isAccount ? sql`a.country` : sql`pa.country`;
    const { rows: counted } = await ctx.db.execute<Counts & { country: string | null }>(sql`
      SELECT CASE WHEN btrim(coalesce(${country}, '')) = '' THEN NULL ELSE ${country} END AS country, ${COUNT_COLUMNS}
      ${from(resultsRelation(q.count, input.selection, ctx))}
      GROUP BY 1 ORDER BY 2 DESC, 1 NULLS LAST`);
    const named = counted.filter((r) => r.country !== null).slice(0, 15);
    const empty = counted.find((r) => r.country === null);
    rows = [...named, ...(empty ? [empty] : [])].map((r) => {
      const counts = { inCampaign: r.inCampaign, contacted: r.contacted, meetings: r.meetings, ql: r.ql };
      return {
        key: r.country ?? NONE,
        kind: "country",
        label: r.country ?? "(no country)",
        campaign: null,
        legacy: false,
        ...counts,
        ...rates(counts),
        drill: drillOf({ country: [r.country ?? NONE] }, input.selection),
      };
    });
  }
  rows = sortRows(rows, q);
  return { count: q.count, dim: q.dim, rows, all };
}

/**
 * Sort within groups: dated campaigns first, legacy tags after (SPEC §3.2f
 * "nhóm riêng"). Ties by label. "campaign" is by start date for dated ones;
 * legacy tags have no date, so newest-first (desc) shows them A to Z.
 */
function sortRows(rows: CampaignResultRow[], q: CampaignResultsQueryT): CampaignResultRow[] {
  const sign = q.dir === "asc" ? 1 : -1;
  const key = (r: CampaignResultRow): number | string | null => {
    switch (q.sort) {
      case "campaign":
        return r.campaign?.startDate ?? r.label.toLowerCase();
      case "meetingRate":
        return r.meetingRate;
      case "qlRate":
        return r.qlRate;
      default:
        return r[q.sort];
    }
  };
  return [...rows].sort((x, y) => {
    if (x.legacy !== y.legacy) return x.legacy ? 1 : -1;
    const a = key(x);
    const b = key(y);
    if (a !== b) {
      if (a === null) return 1;
      if (b === null) return -1;
      return (a < b ? -1 : 1) * (q.sort === "campaign" && x.legacy ? -sign : sign);
    }
    return x.label.toLowerCase() < y.label.toLowerCase() ? -1 : x.label.toLowerCase() > y.label.toLowerCase() ? 1 : 0;
  });
}

