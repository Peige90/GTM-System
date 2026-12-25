// Campaign windows and per-campaign results in SQL (PLAN M4 campaignWindow,
// campaignResults; SPEC §3.2f). One relation, built here, is used both to count
// the cells of the campaign results table and as the `campaignResult`
// drill-down predicate of AccountFilter / ProspectFilter, so a number always
// equals the `total` of the list it opens (AC-17, AC-24).
//
// Per (record, campaign):
// - in campaign: the record carries the tag. Account mode: the account or one
//   of its prospects; prospect mode: the prospect or its account (same as the
//   Tags filter, SPEC §3.3).
// - entry = the earliest entry of a current link (account mode: of the
//   account's own link and its prospects' links; prospect mode: of the
//   prospect's link and its account's link). A link enters at its first tag
//   event when that is a tag_added. When the first one is a tag_removed, or
//   there is none, the tag came from Excel (migration writes no event) and the
//   link entered at start_date, also if it was removed and added again later.
//
//   For merges (G3): moving B's events to A must not hide A's Excel tag. If one
//   side carries the tag from Excel (no event, or first event tag_removed) and
//   the other has a tag_added, the merged link's first event would be that
//   tag_added and the campaign would lose earlier results. applyChangeSet must
//   then write a tag_added with actor `migration` at the migration time for the
//   kept record (entry = max(start_date, that) = start_date).
// - window = [max(start_date, entry), min(end_date + 30 days, today)], days
//   in APP_TIMEZONE, end_date counted in full. `w_e` is exclusive (next day 00:00).
// - contacted: reached Outreach or higher before the window closed (baseline
//   included), the window being non-empty; meetings / ql: first reach of
//   Meeting / Qualified Lead inside the window (reach.ts rules). Account mode:
//   the account itself or one of its prospects (PLAN M4).
// - legacy tags (no dates): in campaign / contacted / meetings / ql by the
//   current status (rolled-up for accounts), SPEC §3.2f "tag cũ".
import { sql, type SQL } from "drizzle-orm";
import { addDays } from "../../domain/time";
import type { CampaignResult } from "../../domain/filters";
import { reachRelation } from "./reach";
import { statusRank } from "./sql";

export type CampaignSelection = CampaignResult["tagId"];
export type CountMode = "account" | "prospect";
export type CampaignMetric = CampaignResult["metric"];
export type CampaignEnv = { today: string; tz: string };

/** Running on `today`: started, and not ended before today (end_date counts in full; AC-24). */
export function runningCond(alias: SQL, today: string): SQL {
  return sql`(${alias}.start_date IS NOT NULL AND ${alias}.start_date <= ${today}::date AND (${alias}.end_date IS NULL OR ${alias}.end_date >= ${today}::date))`;
}

/** Tags of a selection: one campaign, the running ones, or every tag (legacy included, PLAN changelog 20/12). */
function selectionCond(sel: CampaignSelection, env: CampaignEnv): SQL {
  if (sel === "all") return sql`TRUE`;
  if (sel === "running") return runningCond(sql`t`, env.today);
  return sql`t.id = ${sel}`;
}

function tagSet(sel: CampaignSelection, env: CampaignEnv): SQL {
  const next = addDays(env.today, 1);
  return sql`
    SELECT t.id, t.start_date IS NULL AS legacy,
      (t.start_date::timestamp AT TIME ZONE ${env.tz}) AS s_ts,
      (least(coalesce(t.end_date + 31, ${next}::date), ${next}::date)::timestamp AT TIME ZONE ${env.tz}) AS e_ts
    FROM gtm.campaign_tags t WHERE ${selectionCond(sel, env)}`;
}

function links(mode: CountMode): SQL {
  return mode === "account"
    ? sql`
      SELECT x.account_id AS rec, x.account_id AS acc, NULL::uuid AS via, x.tag_id FROM gtm.account_tags x JOIN ts ON ts.id = x.tag_id
      UNION ALL
      SELECT yp.account_id, yp.account_id, y.prospect_id, y.tag_id
      FROM gtm.prospect_tags y JOIN gtm.prospects yp ON yp.id = y.prospect_id JOIN ts ON ts.id = y.tag_id`
    : sql`
      SELECT y.prospect_id AS rec, yp.account_id AS acc, y.prospect_id AS via, y.tag_id
      FROM gtm.prospect_tags y JOIN gtm.prospects yp ON yp.id = y.prospect_id JOIN ts ON ts.id = y.tag_id
      UNION ALL
      SELECT p.id, x.account_id, NULL::uuid, x.tag_id
      FROM gtm.account_tags x JOIN gtm.prospects p ON p.account_id = x.account_id JOIN ts ON ts.id = x.tag_id`;
}

/** (rec, tag_id) of every record in a campaign of the selection: the "In campaign" set. */
export function membershipRelation(mode: CountMode, sel: CampaignSelection, env: CampaignEnv): SQL {
  return sql`
    WITH ts AS (${tagSet(sel, env)}), links AS (${links(mode)})
    SELECT DISTINCT rec, tag_id FROM links`;
}

/** (rec, tag_id, legacy, contacted, meetings, ql) for every record in a campaign of the selection. */
export function resultsRelation(mode: CountMode, sel: CampaignSelection, env: CampaignEnv): SQL {
  const members =
    mode === "account"
      ? sql`SELECT id AS member, id AS rec FROM gtm.accounts UNION ALL SELECT id, account_id FROM gtm.prospects`
      : sql`SELECT id AS member, id AS rec FROM gtm.prospects`;
  const current =
    mode === "account"
      ? sql`SELECT id, ${statusRank(sql`status`)} AS r FROM gtm.accounts`
      : sql`SELECT id, ${statusRank(sql`status`)} AS r FROM gtm.prospects`;
  return sql`
    WITH ts AS (${tagSet(sel, env)}),
    links AS (${links(mode)}),
    entry AS (
      SELECT l.rec, l.tag_id, min(coalesce(
        (SELECT CASE WHEN e.type = 'tag_added' THEN e.created_at END FROM gtm.timeline_events e
          WHERE e.account_id = l.acc AND e.type IN ('tag_added', 'tag_removed') AND e.payload->>'tagId' = l.tag_id::text
            AND ((l.via IS NULL AND e.prospect_id IS NULL) OR e.prospect_id = l.via)
          ORDER BY e.created_at, e.type = 'tag_removed' DESC LIMIT 1),
        ts.s_ts)) AS first_tag
      FROM links l JOIN ts ON ts.id = l.tag_id
      GROUP BY l.rec, l.tag_id
    ),
    win AS (
      SELECT en.rec, en.tag_id, ts.legacy, greatest(ts.s_ts, en.first_tag) AS w_s, ts.e_ts AS w_e
      FROM entry en JOIN ts ON ts.id = en.tag_id
    ),
    reach AS (${reachRelation()}),
    agg AS (
      SELECT w.rec, w.tag_id,
        coalesce(bool_or(r.k = 1 AND (r.baseline OR r.at < w.w_e)), FALSE) AS c,
        coalesce(bool_or(r.k = 2 AND r.counted AND r.at >= w.w_s AND r.at < w.w_e), FALSE) AS m,
        coalesce(bool_or(r.k = 3 AND r.counted AND r.at >= w.w_s AND r.at < w.w_e), FALSE) AS q
      FROM win w
      JOIN (${members}) mm ON mm.rec = w.rec
      LEFT JOIN reach r ON r.member = mm.member
      WHERE NOT w.legacy
      GROUP BY w.rec, w.tag_id
    )
    SELECT w.rec, w.tag_id, w.legacy,
      CASE WHEN w.legacy THEN coalesce(cur.r >= 1, FALSE) ELSE w.w_s < w.w_e AND coalesce(g.c, FALSE) END AS contacted,
      CASE WHEN w.legacy THEN coalesce(cur.r >= 2, FALSE) ELSE w.w_s < w.w_e AND coalesce(g.m, FALSE) END AS meetings,
      CASE WHEN w.legacy THEN coalesce(cur.r >= 3, FALSE) ELSE w.w_s < w.w_e AND coalesce(g.q, FALSE) END AS ql
    FROM win w
    LEFT JOIN agg g ON g.rec = w.rec AND g.tag_id = w.tag_id
    JOIN (${current}) cur ON cur.id = w.rec`;
}

/** Drill-down: `<id column> IN (records of the cell)`. */
export function campaignResultCond(idColumn: SQL, mode: CountMode, cr: CampaignResult, env: CampaignEnv): SQL {
  if (cr.metric === "inCampaign") return sql`${idColumn} IN (SELECT cm.rec FROM (${membershipRelation(mode, cr.tagId, env)}) cm)`;
  const col = sql.raw(cr.metric === "contacted" ? "contacted" : cr.metric === "meetings" ? "meetings" : "ql");
  return sql`${idColumn} IN (SELECT cr.rec FROM (${resultsRelation(mode, cr.tagId, env)}) cr WHERE cr.${col})`;
}
