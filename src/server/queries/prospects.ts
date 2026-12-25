// Prospects list (PLAN M4 queries/prospects.ts, SPEC §3.3 "Chế độ Prospects").
// Country, region, industry, size band and business line come from the account.
import "server-only";
import { sql, type SQL } from "drizzle-orm";
import { ProspectFilter, type ProspectFilterInput, type ProspectSort } from "../../domain/filters";
import { log } from "../log";
import { lastPageAtMost, listText, type Page, type TagRef } from "./accounts";
import { userRef, type ReadCtx } from "./context";
import { outcomeOrder, statusRank } from "./sql";
import { buildProspectWhere } from "./where";

export type ProspectRow = {
  id: string;
  accountId: string;
  prospectKey: string;
  fullName: string | null;
  title: string | null;
  company: string | null;
  seniority: string | null;
  buyingRole: string | null;
  email: string | null;
  phone: string | null;
  linkedin: string | null;
  country: string | null;
  region: string | null;
  industry: string | null;
  sizeBand: string | null;
  businessLine: string | null;
  status: string;
  outcome: string | null;
  meetingDate: string | null;
  lastTouch: string | null;
  channel: string | null;
  ownerPic: string | null;
  nextAction: string | null;
  nextActionDue: string | null;
  notes: string | null;
  sources: string[];
  dataFlags: string[];
  tags: TagRef[];
};

const SORT: Record<ProspectSort, SQL> = {
  fullName: sql`lower(p.full_name)`,
  prospectKey: sql`p.prospect_key`,
  title: sql`lower(p.title)`,
  company: sql`lower(pa.company)`,
  seniority: sql`lower(p.seniority)`,
  buyingRole: sql`lower(p.buying_role)`,
  email: sql`lower(p.email)`,
  phone: sql`p.phone`,
  linkedin: sql`lower(p.linkedin)`,
  country: sql`lower(pa.country)`,
  region: sql`lower(pa.region)`,
  industry: sql`lower(pa.industry)`,
  sizeBand: sql`array_position(ARRAY['1-10','11-50','51-200','201-500','501-1000','1000+']::text[], pa.size_band)`,
  businessLine: sql`pa.business_line`,
  status: statusRank(sql`p.status`),
  outcome: outcomeOrder(sql`p.outcome`),
  meetingDate: sql`p.meeting_date`,
  lastTouch: sql`p.last_touch`,
  channel: sql`lower(p.channel)`,
  ownerPic: sql`lower(p.owner_pic)`,
  nextAction: sql`p.next_action_due`,
  nextActionDue: sql`p.next_action_due`,
  notes: sql`lower(p.notes)`,
};

/** Columns of a prospect row; `list` cuts the long free-text ones. */
export function prospectSelect(list: boolean): SQL {
  const long = (col: string, alias: string) => (list ? listText(sql.raw(`p.${col}`), alias) : sql.raw(`p.${col} AS "${alias}"`));
  return sql`
  p.id, p.account_id AS "accountId", p.prospect_key AS "prospectKey", p.full_name AS "fullName", p.title,
  pa.company, p.seniority, p.buying_role AS "buyingRole", p.email, p.phone, p.linkedin,
  pa.country, pa.region, pa.industry, pa.size_band AS "sizeBand", pa.business_line AS "businessLine",
  p.status, p.outcome, p.meeting_date::text AS "meetingDate", p.last_touch::text AS "lastTouch", p.channel,
  p.owner_pic AS "ownerPic", ${long("next_action", "nextAction")}, p.next_action_due::text AS "nextActionDue",
  ${long("notes", "notes")}, p.sources, p.data_flags AS "dataFlags"`;
}


export function prospectOrder(sort: ProspectSort, dir: "asc" | "desc"): SQL {
  const d = sql.raw(dir === "asc" ? "ASC" : "DESC");
  return sql`${SORT[sort]} ${d} NULLS LAST, lower(p.full_name) ASC NULLS LAST, p.id ASC`;
}

/** Tags of many prospects (the prospect's own tags). */
export async function prospectTagsOf(ctx: ReadCtx, ids: readonly string[]): Promise<Map<string, TagRef[]>> {
  const out = new Map<string, TagRef[]>();
  if (ids.length === 0) return out;
  const { rows } = await ctx.db.execute<{ prospect_id: string; id: string; name: string }>(sql`
    SELECT y.prospect_id, t.id, t.name FROM gtm.prospect_tags y JOIN gtm.campaign_tags t ON t.id = y.tag_id
    WHERE y.prospect_id IN (${sql.join(ids.map((i) => sql`${i}`), sql`, `)}) ORDER BY lower(t.name)`);
  for (const r of rows) out.set(r.prospect_id, [...(out.get(r.prospect_id) ?? []), { id: r.id, name: r.name }]);
  return out;
}

export async function countProspects(ctx: ReadCtx, filter: ProspectFilterInput): Promise<number> {
  const f = ProspectFilter.parse(filter);
  const { rows } = await ctx.db.execute<{ n: number }>(sql`
    SELECT count(*)::int AS n FROM gtm.prospects p JOIN gtm.accounts pa ON pa.id = p.account_id WHERE ${buildProspectWhere(f, ctx)}`);
  return rows[0]!.n;
}

export async function searchProspects(ctx: ReadCtx, filter: ProspectFilterInput): Promise<Page<ProspectRow>> {
  const f = ProspectFilter.parse(filter);
  const where = buildProspectWhere(f, ctx);
  const total = (await ctx.db.execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM gtm.prospects p JOIN gtm.accounts pa ON pa.id = p.account_id WHERE ${where}`)).rows[0]!.n;
  const page = lastPageAtMost(f.page, f.pageSize, total);
  const { rows } = await ctx.db.execute<Omit<ProspectRow, "tags">>(sql`
    SELECT ${prospectSelect(true)} FROM gtm.prospects p JOIN gtm.accounts pa ON pa.id = p.account_id WHERE ${where}
    ORDER BY ${prospectOrder(f.sort, f.dir)}
    LIMIT ${f.pageSize} OFFSET ${(page - 1) * f.pageSize}`);
  const tags = await prospectTagsOf(ctx, rows.map((r) => r.id));
  log.info("query.list", { user: userRef(ctx), mode: "prospects", rows: rows.length, total, page });
  return { rows: rows.map((r) => ({ ...r, tags: tags.get(r.id) ?? [] })), total, page, pageSize: f.pageSize };
}
