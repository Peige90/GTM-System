// Loads the engine Snapshot (src/domain/snapshot.ts) from the database, in the
// D5 order (status desc, company by code point, seq; prospects by account order,
// status desc, full name, seq), sorted in TypeScript, never with SQL ORDER BY on
// text (collations differ between Neon and local Postgres). Dates are read as
// text (node-postgres would turn a `date` into a local-midnight Date).
// Call it inside the transaction that also reads data_version: preview uses
// REPEATABLE READ READ ONLY, commit and the other services hold the write lock.
import { sql, type SQL } from "drizzle-orm";
import { ACCOUNT_FIELDS, ACCOUNT_APP_FIELDS, PROSPECT_FIELDS, PROSPECT_APP_FIELDS, type FieldDef } from "../../domain/fields";
import { compareAccountsD5, compareProspectsD5, type Snapshot, type SnapshotAccount, type SnapshotProspect } from "../../domain/snapshot";
import type { ReviewDecision, Status } from "../../domain/vocab";
import { type DbOrTx, inSequence, readDataVersion } from "./context";

/** Columns of a record as stored: field ids are the column names (fields.ts). */
export const ACCOUNT_COLUMNS: readonly FieldDef[] = [...ACCOUNT_FIELDS, ...ACCOUNT_APP_FIELDS].filter((f) => f.id !== "account_key");
export const PROSPECT_COLUMNS: readonly FieldDef[] = [...PROSPECT_FIELDS, ...PROSPECT_APP_FIELDS].filter((f) => f.id !== "prospect_key");

/** SELECT list for the stored fields of a record (constants only), dates as text. */
export function fieldSelect(defs: readonly FieldDef[], alias: string): SQL {
  return sql.raw(defs.map((f) => (f.kind === "date" ? `${alias}.${f.id}::text AS ${f.id}` : `${alias}.${f.id}`)).join(", "));
}

type Row = Record<string, unknown>;
const text = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));

function fieldsOf(row: Row, defs: readonly FieldDef[], skip: ReadonlySet<string>): Record<string, string | null> {
  const out: Record<string, string | null> = {};
  for (const f of defs) if (!skip.has(f.id) && f.kind !== "list") out[f.id] = text(row[f.id]);
  return out;
}

const LIST_FIELDS = new Set(["sources", "data_flags"]);

export async function loadSnapshot(db: DbOrTx): Promise<Snapshot> {
  const dataVersion = await readDataVersion(db);
  const [acc, pro, aTags, pTags, aAl, pAl, rev, conf, hashes] = await inSequence([
    () => db.execute<Row>(sql`SELECT a.id, a.account_key, a.seq::int AS seq, a.status, a.last_touch::text AS last_touch, a.locked_fields, ${fieldSelect(ACCOUNT_COLUMNS, "a")} FROM gtm.accounts a`),
    () => db.execute<Row>(sql`SELECT p.id, p.prospect_key, p.account_id, p.seq::int AS seq, p.locked_fields, ${fieldSelect(PROSPECT_COLUMNS, "p")} FROM gtm.prospects p`),
    () => db.execute<{ account_id: string; name: string }>(sql`SELECT at.account_id, t.name FROM gtm.account_tags at JOIN gtm.campaign_tags t ON t.id = at.tag_id`),
    () => db.execute<{ prospect_id: string; name: string }>(sql`SELECT pt.prospect_id, t.name FROM gtm.prospect_tags pt JOIN gtm.campaign_tags t ON t.id = pt.tag_id`),
    () => db.execute<{ alias_key: string; account_id: string }>(sql`SELECT alias_key, account_id FROM gtm.account_aliases`),
    () => db.execute<{ kind: "li" | "email"; value: string; prospect_id: string }>(sql`SELECT kind, value, prospect_id FROM gtm.prospect_aliases`),
    () => db.execute<{ id: string; kind: "account" | "prospect"; a: string; b: string; a_key: string; b_key: string; decision: ReviewDecision }>(sql`
      SELECT id, kind, coalesce(a_account_id, a_prospect_id) AS a, coalesce(b_account_id, b_prospect_id) AS b, a_key, b_key, decision
      FROM gtm.merge_reviews
      WHERE decision IN ('pending', 'no') AND coalesce(a_account_id, a_prospect_id) IS NOT NULL AND coalesce(b_account_id, b_prospect_id) IS NOT NULL`),
    () => db.execute<{ account_id: string; prospect_id: string | null; field: string; incoming: string; source: string }>(sql`
      SELECT account_id, prospect_id, payload->>'field' AS field, payload->>'incoming' AS incoming, payload->>'source' AS source
      FROM gtm.timeline_events WHERE type = 'field_conflict' AND payload ? 'field'`),
    () => db.execute<{ account_id: string; prospect_id: string | null; content_hash: string }>(sql`
      SELECT DISTINCT account_id, prospect_id, content_hash FROM gtm.timeline_events
      WHERE type = 'research' AND content_hash IS NOT NULL AND superseded_by IS NULL AND deleted_at IS NULL`),
  ]);
  const tagsOf = (rows: { id: string; name: string }[]) => {
    const m = new Map<string, string[]>();
    for (const r of rows) m.set(r.id, [...(m.get(r.id) ?? []), r.name]);
    for (const v of m.values()) v.sort();
    return m;
  };
  const accountTags = tagsOf(aTags.rows.map((r) => ({ id: r.account_id, name: r.name })));
  const prospectTags = tagsOf(pTags.rows.map((r) => ({ id: r.prospect_id, name: r.name })));
  const skipA = new Set([...LIST_FIELDS]);
  const accounts: SnapshotAccount[] = acc.rows.map((r) => ({
    id: String(r.id),
    key: String(r.account_key),
    seq: Number(r.seq),
    fields: fieldsOf(r, ACCOUNT_COLUMNS, skipA),
    ownStatus: r.own_status as Status,
    status: r.status as Status,
    lastTouch: text(r.last_touch),
    sources: (r.sources as string[]) ?? [],
    dataFlags: (r.data_flags as string[]) ?? [],
    lockedFields: (r.locked_fields as string[]) ?? [],
    tags: accountTags.get(String(r.id)) ?? [],
  }));
  accounts.sort(compareAccountsD5);
  const order = new Map(accounts.map((a, i) => [a.id, i]));
  const skipP = new Set([...LIST_FIELDS, "status"]);
  const prospects: SnapshotProspect[] = pro.rows.map((r) => ({
      id: String(r.id),
      key: String(r.prospect_key),
      accountId: String(r.account_id),
      seq: Number(r.seq),
      fields: fieldsOf(r, PROSPECT_COLUMNS, skipP),
      status: r.status as Status,
      sources: (r.sources as string[]) ?? [],
      dataFlags: (r.data_flags as string[]) ?? [],
      lockedFields: (r.locked_fields as string[]) ?? [],
      tags: prospectTags.get(String(r.id)) ?? [],
  }));
  prospects.sort(compareProspectsD5(order));
  return {
    dataVersion,
    accounts,
    prospects,
    accountAliases: aAl.rows.map((r) => ({ aliasKey: r.alias_key, accountId: r.account_id })),
    prospectAliases: pAl.rows.map((r) => ({ kind: r.kind, value: r.value, prospectId: r.prospect_id })),
    reviews: rev.rows.map((r) => ({ id: r.id, entity: r.kind, aId: r.a, bId: r.b, aKey: r.a_key, bKey: r.b_key, decision: r.decision })),
    conflicts: conf.rows.map((r) => ({ accountId: r.account_id, prospectId: r.prospect_id, field: r.field, incoming: r.incoming, source: r.source })),
    researchHashes: hashes.rows.map((r) => ({ accountId: r.account_id, prospectId: r.prospect_id, contentHash: r.content_hash })),
  };
}
