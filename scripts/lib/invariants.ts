// check-invariants (PLAN M2.6d, M3b rollup): used inside migrate-excel's
// transaction and by scripts/check-invariants.ts on its own. SQL recomputes what
// services keep (rollup, references); the engine's checkInvariants adds the key
// rules (duplicates, aliases on live values) and counts stale stored keys, which
// are reported, never failed or fixed. Counts only.
import { sql } from "drizzle-orm";
import { checkInvariants } from "../../src/domain/engine/index";
import type { DbOrTx } from "../../src/server/services/context";
import { loadSnapshot } from "../../src/server/services/snapshot";
import { STATUSES, sqlList } from "../../src/domain/vocab";
import { C0_CONTROL_SQL } from "../../src/domain/text";

const RANK = sql.raw(`ARRAY[${sqlList(STATUSES)}]::text[]`);

/** jsonb escapes control characters as \\u00XX: match those escapes (tab, LF, CR excluded). */
const C0_CONTROL_JSON = "\\\\u00(0[0-8bcBCeEfF]|1[0-9a-fA-F])";

export type InvariantResult = { ok: boolean; failures: Record<string, number>; counts: Record<string, number> };

export async function invariantReport(db: DbOrTx): Promise<InvariantResult> {
  const { rows } = await db.execute<Record<string, number>>(sql`
    WITH p AS (
      SELECT account_id, max(array_position(${RANK}, status)) AS r, max(last_touch) AS lt FROM gtm.prospects GROUP BY 1
    )
    SELECT
      (SELECT count(*)::int FROM gtm.accounts a LEFT JOIN p ON p.account_id = a.id
        WHERE a.status <> (${RANK})[greatest(array_position(${RANK}, a.own_status), coalesce(p.r, 1))]) AS rollup_status,
      (SELECT count(*)::int FROM gtm.accounts a LEFT JOIN p ON p.account_id = a.id
        WHERE a.last_touch IS DISTINCT FROM greatest(a.own_last_touch, p.lt)) AS rollup_last_touch,
      (SELECT count(*)::int FROM gtm.prospects x WHERE NOT EXISTS (SELECT 1 FROM gtm.accounts a WHERE a.id = x.account_id)) AS orphan_prospects,
      (SELECT count(*)::int FROM gtm.deals x WHERE NOT EXISTS (SELECT 1 FROM gtm.accounts a WHERE a.id = x.account_id)) AS orphan_deals,
      (SELECT count(*)::int FROM gtm.timeline_events x WHERE NOT EXISTS (SELECT 1 FROM gtm.accounts a WHERE a.id = x.account_id)) AS orphan_events,
      (SELECT count(*)::int FROM gtm.timeline_events x WHERE x.prospect_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM gtm.prospects p2 WHERE p2.id = x.prospect_id AND p2.account_id = x.account_id)) AS events_wrong_account,
      (SELECT count(*)::int - count(DISTINCT account_key)::int FROM gtm.accounts) AS duplicate_account_keys,
      (SELECT count(*)::int - count(DISTINCT prospect_key)::int FROM gtm.prospects) AS duplicate_prospect_keys,
      (SELECT count(*)::int FROM gtm.account_aliases al JOIN gtm.accounts a ON a.account_key = al.alias_key AND a.id <> al.account_id) AS alias_on_live_key,
      (SELECT count(*)::int FROM gtm.prospect_aliases al JOIN gtm.prospects p3 ON al.kind = 'email' AND lower(btrim(p3.email)) = al.value AND p3.id <> al.prospect_id) AS prospect_alias_on_live_email,
      -- Records holding a C0 control character an .xlsx cannot carry (gate G5 C7; stripped on input).
      (SELECT count(*)::int FROM gtm.accounts x WHERE x::text ~ ${C0_CONTROL_SQL}) +
      (SELECT count(*)::int FROM gtm.prospects x WHERE x::text ~ ${C0_CONTROL_SQL}) +
      (SELECT count(*)::int FROM gtm.deals x WHERE x::text ~ ${C0_CONTROL_SQL}) +
      (SELECT count(*)::int FROM gtm.timeline_events x WHERE x.payload::text ~ ${C0_CONTROL_JSON}) AS control_characters`);
  const failures = { ...rows[0]! };
  const engine = checkInvariants(await loadSnapshot(db));
  failures.engine_alias_on_live_value = engine.counts.prospectAliasOnLiveValue ?? 0;
  const counts = { accounts: engine.counts.accounts ?? 0, prospects: engine.counts.prospects ?? 0, staleAccountKeys: engine.counts.staleAccountKeys ?? 0, staleProspectKeys: engine.counts.staleProspectKeys ?? 0 };
  return { ok: Object.values(failures).every((v) => v === 0) && engine.ok, failures, counts };
}
