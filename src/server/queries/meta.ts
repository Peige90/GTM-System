// Option lists for filter pickers (PLAN M4 queries/meta.ts, SPEC §3.3 "có tìm,
// có số đếm"), and the sidebar badges. Counts are over all data, not the
// current filter.
import "server-only";
import { sql } from "drizzle-orm";
import { BUSINESS_LINES, OUTCOMES, SENIORITIES, SIZE_BANDS, STATUSES } from "../../domain/vocab";
import { listCampaigns, type Campaign } from "./campaigns";
import { assertAdmin, type ReadCtx } from "./context";
import { textKey } from "./sql";

export type Option = { value: string; label: string; count: number | null };

export type FilterOptions = {
  campaigns: Campaign[];
  tags: Option[];
  /** Accounts / prospects with no tag at all. */
  untagged: number;
  country: Option[];
  region: Option[];
  industry: Option[];
  segment: Option[];
  sizeBand: Option[];
  status: Option[];
  outcome: Option[];
  businessLine: Option[];
  seniority: Option[];
};

const fixed = (values: readonly string[]): Option[] => values.map((v) => ({ value: v, label: v, count: null }));

async function distinct(ctx: ReadCtx, column: "country" | "region" | "industry" | "segment"): Promise<Option[]> {
  const col = textKey(sql.raw(`a.${column}`));
  const { rows } = await ctx.db.execute<{ v: string; n: number }>(sql`
    SELECT ${col} AS v, count(*)::int AS n FROM gtm.accounts a WHERE ${col} <> '' GROUP BY 1 ORDER BY n DESC, 1`);
  return rows.map((r) => ({ value: r.v, label: r.v, count: r.n }));
}

export async function filterOptions(ctx: ReadCtx, mode: "accounts" | "prospects" = "accounts"): Promise<FilterOptions> {
  const [campaigns, tagCounts, untagged, country, region, industry, segment, seniority] = await Promise.all([
    listCampaigns(ctx),
    mode === "accounts"
      ? ctx.db.execute<{ id: string; n: number }>(sql`
          SELECT t.id, (SELECT count(*)::int FROM gtm.accounts a WHERE EXISTS (SELECT 1 FROM gtm.account_tags x WHERE x.account_id = a.id AND x.tag_id = t.id)
            OR EXISTS (SELECT 1 FROM gtm.prospect_tags y JOIN gtm.prospects yp ON yp.id = y.prospect_id WHERE yp.account_id = a.id AND y.tag_id = t.id)) AS n
          FROM gtm.campaign_tags t`)
      : ctx.db.execute<{ id: string; n: number }>(sql`
          SELECT t.id, (SELECT count(*)::int FROM gtm.prospects p WHERE EXISTS (SELECT 1 FROM gtm.prospect_tags y WHERE y.prospect_id = p.id AND y.tag_id = t.id)
            OR EXISTS (SELECT 1 FROM gtm.account_tags x WHERE x.account_id = p.account_id AND x.tag_id = t.id)) AS n
          FROM gtm.campaign_tags t`),
    mode === "accounts"
      ? ctx.db.execute<{ n: number }>(sql`
          SELECT count(*)::int AS n FROM gtm.accounts a WHERE NOT EXISTS (SELECT 1 FROM gtm.account_tags x WHERE x.account_id = a.id)
            AND NOT EXISTS (SELECT 1 FROM gtm.prospect_tags y JOIN gtm.prospects yp ON yp.id = y.prospect_id WHERE yp.account_id = a.id)`)
      : ctx.db.execute<{ n: number }>(sql`
          SELECT count(*)::int AS n FROM gtm.prospects p WHERE NOT EXISTS (SELECT 1 FROM gtm.prospect_tags y WHERE y.prospect_id = p.id)
            AND NOT EXISTS (SELECT 1 FROM gtm.account_tags x WHERE x.account_id = p.account_id)`),
    distinct(ctx, "country"),
    distinct(ctx, "region"),
    distinct(ctx, "industry"),
    distinct(ctx, "segment"),
    ctx.db.execute<{ v: string; n: number }>(sql`
      SELECT ${textKey(sql`seniority`)} AS v, count(*)::int AS n FROM gtm.prospects WHERE ${textKey(sql`seniority`)} <> '' GROUP BY 1 ORDER BY n DESC, 1`),
  ]);
  const counts = new Map(tagCounts.rows.map((r) => [r.id, r.n]));
  const known = new Set(seniority.rows.map((r) => r.v));
  return {
    campaigns,
    tags: campaigns.map((c) => ({ value: c.id, label: c.name, count: counts.get(c.id) ?? 0 })).sort((a, b) => (b.count ?? 0) - (a.count ?? 0) || a.label.localeCompare(b.label)),
    untagged: untagged.rows[0]!.n,
    country,
    region,
    industry,
    segment,
    sizeBand: fixed(SIZE_BANDS),
    status: fixed(STATUSES),
    outcome: fixed(OUTCOMES),
    businessLine: fixed(BUSINESS_LINES),
    seniority: [
      ...seniority.rows.map((r) => ({ value: r.v, label: r.v, count: r.n })),
      ...SENIORITIES.filter((s) => !known.has(s)).map((s) => ({ value: s, label: s, count: 0 })),
    ],
  };
}

/** Sidebar badges (admin): pending merge reviews and users waiting for approval. */
export async function sidebarCounts(ctx: ReadCtx): Promise<{ pendingReviews: number; pendingUsers: number }> {
  assertAdmin(ctx);
  const { rows } = await ctx.db.execute<{ r: number; u: number }>(sql`
    SELECT (SELECT count(*)::int FROM gtm.merge_reviews WHERE decision = 'pending') AS r,
      (SELECT count(*)::int FROM gtm.auth_user WHERE status = 'pending') AS u`);
  return { pendingReviews: rows[0]!.r, pendingUsers: rows[0]!.u };
}

/** Every tag (campaigns and plain tags) for the tag pickers of the write UI, by name. */
export async function allTags(ctx: ReadCtx): Promise<{ id: string; name: string }[]> {
  const { rows } = await ctx.db.execute<{ id: string; name: string }>(sql`SELECT id, name FROM gtm.campaign_tags ORDER BY lower(name), id`);
  return rows;
}
