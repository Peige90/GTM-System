// Accounts list (PLAN M4 queries/accounts.ts, SPEC §3.3). Sort is an enum of
// allowed columns mapped to SQL here; ties are broken by company name, then id,
// so pages are stable. Every call logs one structured line without values.
import "server-only";
import { sql, type SQL } from "drizzle-orm";
import { AccountFilter, type AccountFilterInput, type AccountSort } from "../../domain/filters";
import { log } from "../log";
import { userRef, type ReadCtx } from "./context";
import { outcomeOrder, statusRank } from "./sql";
import { buildAccountWhere } from "./where";

export type TagRef = { id: string; name: string };

export type AccountRow = {
  id: string;
  accountKey: string;
  company: string | null;
  website: string | null;
  linkedinCompany: string | null;
  country: string | null;
  region: string | null;
  city: string | null;
  industry: string | null;
  segment: string | null;
  subSegment: string | null;
  sizeBand: string | null;
  employeesRaw: string | null;
  revenueRaw: string | null;
  accountType: string | null;
  businessLine: string | null;
  priorSmartdevHistory: string | null;
  status: string;
  ownStatus: string;
  outcome: string | null;
  priorityTier: string | null;
  fitScore: string | null;
  ownerPic: string | null;
  prospectCount: number;
  dealCount: number;
  dealValueUsd: string | null;
  channelLeadSource: string | null;
  firstTouch: string | null;
  lastTouch: string | null;
  nextAction: string | null;
  nextActionDue: string | null;
  whyNowSignal: string | null;
  outreachAngle: string | null;
  directoryProfile: string | null;
  notes: string | null;
  sources: string[];
  sourceCount: number;
  dataFlags: string[];
  tags: TagRef[];
};

export type Page<T> = { rows: T[]; total: number; page: number; pageSize: number };

/** A page past the end shows the last page (review L1). */
export function lastPageAtMost(page: number, pageSize: number, total: number): number {
  return Math.max(1, Math.min(page, Math.ceil(total / pageSize)));
}

const prospectCount = sql`(SELECT count(*)::int FROM gtm.prospects c WHERE c.account_id = a.id)`;
const dealCount = sql`(SELECT count(*)::int FROM gtm.deals d WHERE d.account_id = a.id)`;
const dealValue = sql`(SELECT sum(d.amount_usd) FROM gtm.deals d WHERE d.account_id = a.id)`;

const SORT: Record<AccountSort, SQL> = {
  company: sql`lower(a.company)`,
  accountKey: sql`a.account_key`,
  website: sql`lower(a.website)`,
  linkedinCompany: sql`lower(a.linkedin_company)`,
  country: sql`lower(a.country)`,
  region: sql`lower(a.region)`,
  city: sql`lower(a.city)`,
  industry: sql`lower(a.industry)`,
  segment: sql`lower(a.segment)`,
  subSegment: sql`lower(a.sub_segment)`,
  sizeBand: sql`array_position(ARRAY['1-10','11-50','51-200','201-500','501-1000','1000+']::text[], a.size_band)`,
  employeesRaw: sql`lower(a.employees_raw)`,
  revenueRaw: sql`lower(a.revenue_raw)`,
  accountType: sql`lower(a.account_type)`,
  businessLine: sql`a.business_line`,
  priorSmartdevHistory: sql`lower(a.prior_smartdev_history)`,
  status: statusRank(sql`a.status`),
  outcome: outcomeOrder(sql`a.outcome`),
  priorityTier: sql`lower(a.priority_tier)`,
  fitScore: sql`a.fit_score`,
  ownerPic: sql`lower(a.owner_pic)`,
  prospectCount,
  dealCount,
  dealValueUsd: dealValue,
  channelLeadSource: sql`lower(a.channel_lead_source)`,
  firstTouch: sql`a.first_touch`,
  lastTouch: sql`a.last_touch`,
  nextAction: sql`a.next_action_due`,
  nextActionDue: sql`a.next_action_due`,
  whyNowSignal: sql`lower(a.why_now_signal)`,
  outreachAngle: sql`lower(a.outreach_angle)`,
  directoryProfile: sql`lower(a.directory_profile)`,
  notes: sql`lower(a.notes)`,
  sourceCount: sql`cardinality(a.sources)`,
};

/** Long text columns are cut to this many characters (+ "…") in lists; the detail page reads them whole (review L6). */
export const LIST_TEXT_MAX = 200;

/** A text column for a list row: at most LIST_TEXT_MAX characters, "…" when cut. */
export function listText(column: SQL, alias: string): SQL {
  return sql`CASE WHEN length(${column}) > ${LIST_TEXT_MAX} THEN left(${column}, ${LIST_TEXT_MAX}) || '…' ELSE ${column} END AS ${sql.identifier(alias)}`;
}

/** Columns of an account row; `list` cuts the long free-text ones. */
export function accountSelect(list: boolean): SQL {
  const long = (col: string, alias: string) => (list ? listText(sql.raw(`a.${col}`), alias) : sql.raw(`a.${col} AS "${alias}"`));
  return sql`
  a.id, a.account_key AS "accountKey", a.company, a.website, a.linkedin_company AS "linkedinCompany",
  a.country, a.region, a.city, a.industry, a.segment, a.sub_segment AS "subSegment", a.size_band AS "sizeBand",
  a.employees_raw AS "employeesRaw", a.revenue_raw AS "revenueRaw", a.account_type AS "accountType",
  a.business_line AS "businessLine", ${long("prior_smartdev_history", "priorSmartdevHistory")},
  a.status, a.own_status AS "ownStatus", a.outcome, a.priority_tier AS "priorityTier", a.fit_score AS "fitScore",
  a.owner_pic AS "ownerPic", ${prospectCount} AS "prospectCount", ${dealCount} AS "dealCount",
  ${dealValue}::text AS "dealValueUsd", a.channel_lead_source AS "channelLeadSource",
  a.first_touch::text AS "firstTouch", a.last_touch::text AS "lastTouch", ${long("next_action", "nextAction")},
  a.next_action_due::text AS "nextActionDue", ${long("why_now_signal", "whyNowSignal")}, ${long("outreach_angle", "outreachAngle")},
  ${long("directory_profile", "directoryProfile")}, ${long("notes", "notes")}, a.sources, cardinality(a.sources) AS "sourceCount",
  a.data_flags AS "dataFlags"`;
}


/** Order: the sort column (NULLs last either way), then company, then id. */
export function accountOrder(sort: AccountSort, dir: "asc" | "desc"): SQL {
  const d = sql.raw(dir === "asc" ? "ASC" : "DESC");
  return sql`${SORT[sort]} ${d} NULLS LAST, lower(a.company) ASC NULLS LAST, a.id ASC`;
}

/** Tags of many accounts (the account's own tags). */
export async function accountTagsOf(ctx: ReadCtx, ids: readonly string[]): Promise<Map<string, TagRef[]>> {
  const out = new Map<string, TagRef[]>();
  if (ids.length === 0) return out;
  const { rows } = await ctx.db.execute<{ account_id: string; id: string; name: string }>(sql`
    SELECT x.account_id, t.id, t.name FROM gtm.account_tags x JOIN gtm.campaign_tags t ON t.id = x.tag_id
    WHERE x.account_id IN (${sql.join(ids.map((i) => sql`${i}`), sql`, `)}) ORDER BY lower(t.name)`);
  for (const r of rows) out.set(r.account_id, [...(out.get(r.account_id) ?? []), { id: r.id, name: r.name }]);
  return out;
}

export async function countAccounts(ctx: ReadCtx, filter: AccountFilterInput): Promise<number> {
  const f = AccountFilter.parse(filter);
  const { rows } = await ctx.db.execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM gtm.accounts a WHERE ${buildAccountWhere(f, ctx)}`);
  return rows[0]!.n;
}

export async function searchAccounts(ctx: ReadCtx, filter: AccountFilterInput): Promise<Page<AccountRow>> {
  const f = AccountFilter.parse(filter);
  const where = buildAccountWhere(f, ctx);
  const total = (await ctx.db.execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM gtm.accounts a WHERE ${where}`)).rows[0]!.n;
  const page = lastPageAtMost(f.page, f.pageSize, total);
  const { rows } = await ctx.db.execute<Omit<AccountRow, "tags">>(sql`
    SELECT ${accountSelect(true)} FROM gtm.accounts a WHERE ${where}
    ORDER BY ${accountOrder(f.sort, f.dir)}
    LIMIT ${f.pageSize} OFFSET ${(page - 1) * f.pageSize}`);
  const tags = await accountTagsOf(ctx, rows.map((r) => r.id));
  log.info("query.list", { user: userRef(ctx), mode: "accounts", rows: rows.length, total, page });
  return { rows: rows.map((r) => ({ ...r, tags: tags.get(r.id) ?? [] })), total, page, pageSize: f.pageSize };
}
