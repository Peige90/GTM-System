// "First time a record reached status X" in SQL (PLAN M4 goalProgress and
// campaignWindow; same rules as src/domain/status-history.ts firstReach):
// - input: every `created` / `status_changed` event of a record; after a merge
//   the kept record owns the events of both, so the earliest reach wins;
// - reaching X means rank >= rank(X);
// - when the earliest event that reaches X is a migration event, the record
//   had X before tracking began (baseline): it never counts in a period;
// - business decision (G-R brief): a status raised by an import does not count
//   as a Call / QL / campaign Meeting either. The import event still marks the
//   first reach (a later manual change cannot "reach" it again), and it still
//   counts as "contacted before the window closed". Flip the constant below to
//   count import-raised statuses.
// tests/integration/queries-oracle.test.ts checks this against an independent
// computation (tests/support/read-oracle.ts).
import { sql, type SQL } from "drizzle-orm";
import { statusRank } from "./sql";

/** false: a first reach raised by an import (timeline_events.import_batch_id set) is not counted in any period. */
export const IMPORT_RAISED_STATUS_COUNTS = false;

/** Thresholds by rank: 1 Outreach (contacted), 2 Meeting (calls), 3 Qualified Lead. */
export const REACH = { outreach: 1, meeting: 2, ql: 3 } as const;

/**
 * Rows (member, k, at, baseline, counted): for every record (`member` =
 * prospect id for prospect events, account id for the account's own events)
 * and every threshold k in 1..3 it reached, its first reach.
 */
export function reachRelation(): SQL {
  const rank = statusRank(sql`coalesce(e.payload->>'to', e.payload->>'status')`);
  const importCounts = sql.raw(IMPORT_RAISED_STATUS_COUNTS ? "TRUE" : "FALSE");
  return sql`
    SELECT DISTINCT ON (se.member, k.k)
      se.member, k.k, se.at, se.baseline,
      (NOT se.baseline AND (${importCounts} OR NOT se.by_import)) AS counted
    FROM (
      SELECT coalesce(e.prospect_id, e.account_id) AS member, e.created_at AS at,
        e.actor = 'migration' AS baseline, e.import_batch_id IS NOT NULL AS by_import, ${rank} AS r
      FROM gtm.timeline_events e
      WHERE e.type IN ('created', 'status_changed')
    ) se
    JOIN (VALUES (1), (2), (3)) AS k(k) ON se.r >= k.k
    ORDER BY se.member, k.k, se.at, se.baseline DESC`;
}
