// The single source of every list condition (PLAN M4): buildAccountWhere and
// buildProspectWhere turn an AccountFilter / ProspectFilter into one SQL
// condition. The lists, every dashboard number and every drill-down use these
// two functions, so a number equals the `total` of the list it opens.
// Aliases: accounts are `a`; prospects are `p` joined to their account `pa`.
import { sql, type SQL } from "drizzle-orm";
import type { AccountFilter, ProspectFilter } from "../../domain/filters";
import { addDays, windowStart } from "../../domain/time";
import { NONE } from "../../domain/vocab";
import { campaignResultCond, type CampaignEnv } from "./campaign-sql";
import { and, blank, containsPattern, list, openOutcome, or } from "./sql";

export type WhereEnv = CampaignEnv;

/** `values` of a text column, `none` = empty. */
function textIn(column: SQL, values: readonly string[]): SQL | null {
  if (values.length === 0) return null;
  const real = values.filter((v) => v !== NONE);
  const parts: SQL[] = [];
  if (real.length) parts.push(sql`${column} IN (${list(real)})`);
  if (real.length !== values.length) parts.push(blank(column));
  return or(parts);
}

function enumIn(column: SQL, values: readonly string[]): SQL | null {
  return values.length ? sql`${column} IN (${list(values)})` : null;
}

function accountTagged(accountId: SQL, tagIds: readonly string[]): SQL {
  return sql`(EXISTS (SELECT 1 FROM gtm.account_tags x WHERE x.account_id = ${accountId} AND x.tag_id IN (${list(tagIds)}))
    OR EXISTS (SELECT 1 FROM gtm.prospect_tags y JOIN gtm.prospects yp ON yp.id = y.prospect_id WHERE yp.account_id = ${accountId} AND y.tag_id IN (${list(tagIds)})))`;
}

function accountUntagged(accountId: SQL): SQL {
  return sql`(NOT EXISTS (SELECT 1 FROM gtm.account_tags x WHERE x.account_id = ${accountId})
    AND NOT EXISTS (SELECT 1 FROM gtm.prospect_tags y JOIN gtm.prospects yp ON yp.id = y.prospect_id WHERE yp.account_id = ${accountId}))`;
}

const FOLLOW_UP_STATUSES = ["Meeting", "Qualified Lead"] as const;
const CONTACTED_STATUSES = ["Outreach", "Meeting", "Qualified Lead"] as const;

/** Meeting/QL, outcome Open, last touch 31–90 days before today (SPEC §3.2a/b). */
function followUpCond(t: string, today: string): SQL {
  const s = sql.raw(t);
  return sql`${s}.status IN (${list(FOLLOW_UP_STATUSES)}) AND ${s}.outcome = 'Open'
    AND ${s}.last_touch >= ${addDays(today, -90)}::date AND ${s}.last_touch <= ${addDays(today, -31)}::date`;
}

function dueConds(t: string, f: { overdue?: true; dueToday?: true; followUp?: true; contacted?: true }, today: string, out: SQL[]) {
  const s = sql.raw(t);
  if (f.overdue) out.push(sql`${openOutcome(sql`${s}.outcome`)} AND ${s}.next_action_due < ${today}::date`);
  if (f.dueToday) out.push(sql`${openOutcome(sql`${s}.outcome`)} AND ${s}.next_action_due = ${today}::date`);
  if (f.followUp) out.push(followUpCond(t, today));
  if (f.contacted) out.push(sql`${s}.status IN (${list(CONTACTED_STATUSES)})`);
}

export function buildAccountWhere(f: AccountFilter, env: WhereEnv): SQL {
  const c: SQL[] = [];
  const push = (x: SQL | null) => x && c.push(x);
  if (f.tags.length) {
    const ids = f.tags.filter((t) => t !== NONE);
    const parts: SQL[] = [];
    if (ids.length) parts.push(accountTagged(sql`a.id`, ids));
    if (ids.length !== f.tags.length) parts.push(accountUntagged(sql`a.id`));
    c.push(or(parts));
  }
  push(textIn(sql`a.country`, f.country));
  push(textIn(sql`a.region`, f.region));
  push(textIn(sql`a.industry`, f.industry));
  push(textIn(sql`a.segment`, f.segment));
  push(textIn(sql`a.size_band`, f.sizeBand));
  push(enumIn(sql`a.status`, f.status));
  push(enumIn(sql`a.outcome`, f.outcome));
  push(enumIn(sql`a.business_line`, f.businessLine));
  if (f.q) {
    const p = containsPattern(f.q);
    c.push(sql`a.company ILIKE ${p} OR a.website ILIKE ${p} OR a.account_key ILIKE ${p}`);
  }
  if (f.noProspects) c.push(sql`NOT EXISTS (SELECT 1 FROM gtm.prospects np WHERE np.account_id = a.id)`);
  if (f.missingIndustry) c.push(blank(sql`a.industry`));
  if (f.dataFlag) c.push(sql`${f.dataFlag} = ANY(a.data_flags)`);
  if (f.todo) {
    c.push(sql`${openOutcome(sql`a.outcome`)} AND (a.next_action_due <= ${env.today}::date OR (${followUpCond("a", env.today)}))`);
  }
  if (f.dormant) {
    c.push(sql`a.status IN (${list(CONTACTED_STATUSES)}) AND ${openOutcome(sql`a.outcome`)}
      AND (a.last_touch IS NULL OR a.last_touch < ${addDays(env.today, -90)}::date)`);
  }
  if (f.lastTouchBucket === "90-180") {
    c.push(sql`a.last_touch < ${addDays(env.today, -90)}::date AND a.last_touch >= ${addDays(env.today, -180)}::date`);
  } else if (f.lastTouchBucket === "180+") {
    c.push(sql`a.last_touch < ${addDays(env.today, -180)}::date`);
  } else if (f.lastTouchBucket === NONE) {
    c.push(sql`a.last_touch IS NULL`);
  }
  dueConds("a", f, env.today, c);
  if (f.researchWithinDays) {
    const since = windowStart(env.today, f.researchWithinDays, env.tz);
    c.push(sql`EXISTS (SELECT 1 FROM gtm.timeline_events re
      WHERE re.account_id = a.id AND re.type = 'research' AND re.deleted_at IS NULL AND re.superseded_by IS NULL
        AND (re.created_at >= ${since} OR EXISTS (SELECT 1 FROM gtm.research_sources rs WHERE rs.event_id = re.id AND rs.observed_at >= ${since})))`);
  }
  if (f.campaignResult) c.push(campaignResultCond(sql`a.id`, "account", f.campaignResult, env));
  return and(c);
}

/**
 * Follow up now, prospect rows (SPEC §3.2b): open outcome and (next action due
 * today or earlier, or Meeting/QL + Open + last touch 31–90 days). ProspectFilter
 * has no `todo` field (contract gap, reported), so this list has no drill-down.
 */
export function prospectTodoCond(env: WhereEnv): SQL {
  return sql`${openOutcome(sql`p.outcome`)} AND (p.next_action_due <= ${env.today}::date OR (${followUpCond("p", env.today)}))`;
}

export function buildProspectWhere(f: ProspectFilter, env: WhereEnv): SQL {
  const c: SQL[] = [];
  const push = (x: SQL | null) => x && c.push(x);
  if (f.tags.length) {
    const ids = f.tags.filter((t) => t !== NONE);
    const parts: SQL[] = [];
    if (ids.length) {
      parts.push(sql`EXISTS (SELECT 1 FROM gtm.prospect_tags y WHERE y.prospect_id = p.id AND y.tag_id IN (${list(ids)}))
        OR EXISTS (SELECT 1 FROM gtm.account_tags x WHERE x.account_id = p.account_id AND x.tag_id IN (${list(ids)}))`);
    }
    if (ids.length !== f.tags.length) {
      parts.push(sql`NOT EXISTS (SELECT 1 FROM gtm.prospect_tags y WHERE y.prospect_id = p.id)
        AND NOT EXISTS (SELECT 1 FROM gtm.account_tags x WHERE x.account_id = p.account_id)`);
    }
    c.push(or(parts));
  }
  push(textIn(sql`pa.country`, f.country));
  push(textIn(sql`pa.region`, f.region));
  push(textIn(sql`pa.industry`, f.industry));
  push(textIn(sql`pa.size_band`, f.sizeBand));
  push(enumIn(sql`pa.business_line`, f.businessLine));
  push(enumIn(sql`p.status`, f.status));
  push(enumIn(sql`p.outcome`, f.outcome));
  push(textIn(sql`p.seniority`, f.seniority));
  if (f.q) {
    const q = containsPattern(f.q);
    c.push(sql`p.full_name ILIKE ${q} OR p.email ILIKE ${q} OR p.title ILIKE ${q} OR pa.company ILIKE ${q}`);
  }
  dueConds("p", f, env.today, c);
  if (f.campaignResult) c.push(campaignResultCond(sql`p.id`, "prospect", f.campaignResult, env));
  return and(c);
}
