// Review & data reads (PLAN M5.7, SPEC §3.6), admin only: the pending merge
// reviews, oldest first, one at a time with both records side by side.
// Answers go through review#decideAction (services/review).
import "server-only";
import { sql } from "drizzle-orm";
import { assertAdmin, type ReadCtx } from "./context";

export type ReviewSide = {
  id: string | null;
  /** Key and label as detected (shown when the record is gone). */
  key: string;
  label: string;
  rows: [string, string | null][];
};

export type PendingReview = {
  id: string;
  kind: "account" | "prospect";
  reason: string | null;
  detectedAt: Date;
  a: ReviewSide;
  b: ReviewSide;
};

type AccountSide = { id: string; company: string | null; account_key: string; website: string | null; country: string | null; industry: string | null; size_band: string | null; status: string; owner_pic: string | null; prospects: number; deals: number; tags: string | null; sources: string[] };
type ProspectSide = { id: string; full_name: string | null; prospect_key: string; company: string | null; title: string | null; email: string | null; linkedin: string | null; phone: string | null; status: string; tags: string | null; sources: string[] };

async function accountSide(ctx: ReadCtx, id: string | null): Promise<[string, string | null][] | null> {
  if (!id) return null;
  const { rows } = await ctx.db.execute<AccountSide>(sql`
    SELECT a.id, a.company, a.account_key, a.website, a.country, a.industry, a.size_band, a.status, a.owner_pic, a.sources,
      (SELECT count(*)::int FROM gtm.prospects p WHERE p.account_id = a.id) AS prospects,
      (SELECT count(*)::int FROM gtm.deals d WHERE d.account_id = a.id) AS deals,
      (SELECT string_agg(t.name, '; ' ORDER BY t.name) FROM gtm.account_tags x JOIN gtm.campaign_tags t ON t.id = x.tag_id WHERE x.account_id = a.id) AS tags
    FROM gtm.accounts a WHERE a.id = ${id}`);
  const r = rows[0];
  if (!r) return null;
  return [
    ["Company", r.company],
    ["Account key", r.account_key],
    ["Website", r.website],
    ["Country", r.country],
    ["Industry", r.industry],
    ["Size band", r.size_band ?? "No data"],
    ["Status", r.status],
    ["Owner", r.owner_pic],
    ["Prospects", String(r.prospects)],
    ["Deals", String(r.deals)],
    ["Tags", r.tags],
    ["Sources", r.sources.join(" · ") || null],
  ];
}

async function prospectSide(ctx: ReadCtx, id: string | null): Promise<[string, string | null][] | null> {
  if (!id) return null;
  const { rows } = await ctx.db.execute<ProspectSide>(sql`
    SELECT p.id, p.full_name, p.prospect_key, a.company, p.title, p.email, p.linkedin, p.phone, p.status, p.sources,
      (SELECT string_agg(t.name, '; ' ORDER BY t.name) FROM gtm.prospect_tags x JOIN gtm.campaign_tags t ON t.id = x.tag_id WHERE x.prospect_id = p.id) AS tags
    FROM gtm.prospects p JOIN gtm.accounts a ON a.id = p.account_id WHERE p.id = ${id}`);
  const r = rows[0];
  if (!r) return null;
  return [
    ["Full name", r.full_name],
    ["Prospect key", r.prospect_key],
    ["Company", r.company],
    ["Title", r.title],
    ["Email", r.email],
    ["LinkedIn", r.linkedin],
    ["Phone", r.phone],
    ["Status", r.status],
    ["Tags", r.tags],
    ["Sources", r.sources.join(" · ") || null],
  ];
}

/** Number of pending reviews and the one at `index` (0-based, oldest first; clamped). */
export async function pendingReview(ctx: ReadCtx, index: number): Promise<{ total: number; index: number; review: PendingReview | null }> {
  assertAdmin(ctx);
  const total = (await ctx.db.execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM gtm.merge_reviews WHERE decision = 'pending'`)).rows[0]!.n;
  if (!total) return { total, index: 0, review: null };
  const at = Math.max(0, Math.min(Math.floor(index), total - 1));
  const { rows } = await ctx.db.execute<{ id: string; kind: "account" | "prospect"; reason: string | null; detected_at: Date; a: string | null; b: string | null; a_key: string; b_key: string; a_label: string; b_label: string }>(sql`
    SELECT id, kind, reason, detected_at, coalesce(a_account_id, a_prospect_id) AS a, coalesce(b_account_id, b_prospect_id) AS b, a_key, b_key, a_label, b_label
    FROM gtm.merge_reviews WHERE decision = 'pending' ORDER BY detected_at, id OFFSET ${at} LIMIT 1`);
  const r = rows[0]!;
  const side = r.kind === "account" ? accountSide : prospectSide;
  const [a, b] = await Promise.all([side(ctx, r.a), side(ctx, r.b)]);
  return {
    total,
    index: at,
    review: {
      id: r.id,
      kind: r.kind,
      reason: r.reason,
      detectedAt: r.detected_at,
      a: { id: r.a, key: r.a_key, label: r.a_label, rows: a ?? [] },
      b: { id: r.b, key: r.b_key, label: r.b_label, rows: b ?? [] },
    },
  };
}
