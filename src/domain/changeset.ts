// ChangeSet: the language-neutral result of the MergeEngine (PLAN M3a). The TS
// engine and, if the circuit breaker fires, the vendored PY engine (B′) both
// emit it; applyChangeSet (M3b) is its only consumer. JSON Schema:
// src/domain/changeset.schema.json, regenerated with `pnpm changeset:schema`
// (a unit test fails when it is stale).
//
// References: an existing record is its uuid; a record created by this
// ChangeSet is a temporary id `tmp:acc:<n>` / `tmp:pro:<n>`, replaced by a real
// uuid in applyChangeSet. Field ids are the column names of src/domain/fields.ts.
import { TEXT_MAX } from "./timeline";
import { z } from "zod";
import { ACCOUNT_FIELD_IDS, PROSPECT_FIELD_IDS } from "./fields";
import { TIMELINE_PAYLOADS, EVENT_TYPES, type EventPayload, type EventType } from "./timeline";
import { ENTITY_KINDS } from "./vocab";

/*
 * What applyChangeSet (M3b, gate G3) DERIVES from `merges[]` — there are no
 * separate review/move operations in a ChangeSet, so G3 must not invent them.
 * For each merge "drop B into keep A", in one transaction, before B is deleted:
 *  - pending merge_reviews that point at B become `superseded`;
 *  - "No" decisions of B move to A; self-pairs (A, A) and pairs A already has are dropped (ON CONFLICT DO NOTHING);
 *  - B's EXISTING alias rows (account_aliases; prospect_aliases) are re-pointed to A — nothing else.
 *    applyChangeSet never derives an alias itself, in particular never key(B): every NEW alias is listed
 *    in `aliases` by the engine — PY adds account_key(B) recomputed at merge time and B's Key phụ, skipping
 *    anything equal to key(A) (PY 743-745; with an auto-merge on key collision that is nothing), and
 *    B's LinkedIn/email when they differ from A's (D16). An alias already owned by another record C stays
 *    with C and yields a review A–C (PLAN §3.3);
 *  - prospects, deals, tags and timeline events of B move to A; a research entry duplicated on A
 *    (same account, prospect, content hash) gets `superseded_by` the older one and its research_sources move (D15);
 *  - locked_fields(A) := locked_fields(A) ∪ locked_fields(B) (PLAN §3.4).
 * RESTRICT foreign keys make a forgotten move fail loudly at B's delete.
 *
 * Rows: `rowRefs[].row` and `skippedRows[].row` count the body rows of every table
 * given to the engine, 0-based, in input order (table by table; header rows not
 * counted). `ingestTables(tables, ctx)` in src/domain/engine is the seam services
 * call (one file = its tables in reader order); `ingestRecords` is the one-table
 * form for header-keyed rows (MCP).
 */
export const CHANGESET_VERSION = 1;

export const TempAccountId = z.string().regex(/^tmp:acc:[0-9]{1,9}$/);
export const TempProspectId = z.string().regex(/^tmp:pro:[0-9]{1,9}$/);
export const AccountRef = z.union([z.uuid(), TempAccountId]);
export const ProspectRef = z.union([z.uuid(), TempProspectId]);

const value = z.union([z.string().max(TEXT_MAX), z.null()]);
const list = z.array(z.string().max(2_000)).max(500);

const accountFieldId = z.enum(ACCOUNT_FIELD_IDS.filter((f) => f !== "account_key") as [string, ...string[]]);
const prospectFieldId = z.enum(PROSPECT_FIELD_IDS.filter((f) => f !== "prospect_key") as [string, ...string[]]);
/** Field values: text/date fields are strings (dates `YYYY-MM-DD`) or null; Sources and Data flag are lists. */
const accountValues = z.partialRecord(accountFieldId, z.union([value, list]));
const prospectValues = z.partialRecord(prospectFieldId, z.union([value, list]));
const lockedFields = z.array(z.string().regex(/^[a-z][a-z0-9_]{0,62}$/)).max(100);

const key = z.string().min(1).max(1_000);

const eventOf = <T extends EventType>(type: T) =>
  z.strictObject({ type: z.literal(type), accountRef: AccountRef, prospectRef: ProspectRef.nullable(), payload: TIMELINE_PAYLOADS[type] });
/** Listed one by one (not mapped over EVENT_TYPES) so z.infer keeps each payload type; the order is EVENT_TYPES'. */
const EVENT_SCHEMAS = [
  eventOf("created"),
  eventOf("status_changed"),
  eventOf("outcome_changed"),
  eventOf("field_changed"),
  eventOf("field_conflict"),
  eventOf("tag_added"),
  eventOf("tag_removed"),
  eventOf("merged"),
  eventOf("note"),
  eventOf("research"),
  eventOf("next_action_set"),
  eventOf("field_unlocked"),
  eventOf("note_edited"),
  eventOf("note_deleted"),
] as const;
if (EVENT_SCHEMAS.map((s) => s.shape.type.value).join() !== EVENT_TYPES.join()) throw new Error("ChangeSetEvent must list every timeline event type, in EVENT_TYPES order");
export const ChangeSetEvent = z.discriminatedUnion("type", EVENT_SCHEMAS);
export type ChangeSetEvent = z.infer<typeof ChangeSetEvent>;

export const ChangeSet = z.strictObject({
  version: z.literal(CHANGESET_VERSION),
  /** The engine that produced it (parity and B′ reports). */
  engine: z.enum(["ts", "py"]),
  accounts: z.strictObject({
    create: z.array(z.strictObject({ ref: TempAccountId, key, seq: z.int().nonnegative(), fields: accountValues, lockedFields })),
    update: z.array(
      z.strictObject({
        id: z.uuid(),
        /** New natural key when it changes (finalize recomputes keys). */
        key: key.optional(),
        set: accountValues,
        lockedFields: lockedFields.optional(),
      }),
    ),
  }),
  prospects: z.strictObject({
    create: z.array(
      z.strictObject({ ref: TempProspectId, accountRef: AccountRef, key, seq: z.int().nonnegative(), fields: prospectValues, lockedFields }),
    ),
    update: z.array(
      z.strictObject({
        id: z.uuid(),
        key: key.optional(),
        /** Prospect moved to another account (merge of accounts). */
        accountRef: AccountRef.optional(),
        set: prospectValues,
        lockedFields: lockedFields.optional(),
      }),
    ),
  }),
  /**
   * B (drop) merged into A (keep), in order. applyChangeSet moves prospects,
   * deals, tags, timeline, aliases and "No" reviews of B to A, supersedes B's
   * pending reviews, then deletes B (PLAN §3.3, M3b review).
   */
  merges: z.array(
    z.strictObject({
      entity: z.enum(ENTITY_KINDS),
      keep: z.union([AccountRef, ProspectRef]),
      drop: z.union([AccountRef, ProspectRef]),
      reason: z.enum(["review", "auto_key", "edit_collision"]),
      reviewId: z.uuid().nullable(),
    }),
  ),
  aliases: z.strictObject({
    account: z.array(z.strictObject({ aliasKey: key, accountRef: AccountRef, reason: z.string().max(500).nullable() })),
    prospect: z.array(z.strictObject({ kind: z.enum(["li", "email"]), value: key, prospectRef: ProspectRef })),
  }),
  reviews: z.strictObject({
    create: z.array(
      z.strictObject({
        entity: z.enum(ENTITY_KINDS),
        a: z.union([AccountRef, ProspectRef]),
        b: z.union([AccountRef, ProspectRef]),
        reason: z.string().max(1_000),
        aKey: key,
        bKey: key,
        aLabel: z.string().max(1_000),
        bLabel: z.string().max(1_000),
      }),
    ),
  }),
  tags: z.strictObject({
    /** Tags created by name when missing (ensureTag). */
    ensure: z.array(z.string().trim().min(1).max(200)),
    add: z.array(z.strictObject({ entity: z.enum(ENTITY_KINDS), ref: z.union([AccountRef, ProspectRef]), tagName: z.string().min(1).max(200) })),
    remove: z.array(z.strictObject({ entity: z.enum(ENTITY_KINDS), ref: z.union([AccountRef, ProspectRef]), tagName: z.string().min(1).max(200) })),
  }),
  /** Events in order; actor, source label, batch and time come from the apply context. Never `research` (D15: services/ingest makes those from rowRefs). */
  events: z.array(ChangeSetEvent),
  /**
   * One entry per input row that was ingested: the account (and prospect)
   * it matched or created, resolved after finalize (a merged record points at
   * the record kept). `row`: 0-based count of body rows across all tables, in input order.
   */
  rowRefs: z.array(z.strictObject({ row: z.int().nonnegative(), accountRef: AccountRef, prospectRef: ProspectRef.nullable() })),
  /** Rows not ingested, with a reason code and no data value: no company (D14); D9 app-export prospect rows (unknown account, placed under another account, no person). */
  skippedRows: z.array(z.strictObject({ row: z.int().nonnegative(), reason: z.enum(["missing_company", "unknown_account", "account_mismatch", "missing_person"]) })),
  summary: z.strictObject({
    rows: z.int().nonnegative(),
    accountsNew: z.int().nonnegative(),
    accountsMatched: z.int().nonnegative(),
    prospectsNew: z.int().nonnegative(),
    prospectsMatched: z.int().nonnegative(),
    reviews: z.int().nonnegative(),
    skipped: z.int().nonnegative(),
    mergedAccounts: z.int().nonnegative(),
    mergedProspects: z.int().nonnegative(),
  }),
});

export type ChangeSet = z.infer<typeof ChangeSet>;

type EventRefs = { accountRef: string; prospectRef: string | null };
const entityOfRefs = (r: EventRefs) => (r.prospectRef ? "prospect" : "account") as "account" | "prospect";

/**
 * ChangeSet event builders, shaped like timeline.ts `events` (entity derived from the
 * target). Those build database rows (uuid targets, actor, source) and cannot take the
 * temp refs of a ChangeSet; payloads are checked by ChangeSet.parse.
 */
export const changeSetEvents = {
  created: (r: EventRefs, p: Omit<EventPayload<"created">, "entity">): ChangeSetEvent => ({ type: "created", ...r, payload: { entity: entityOfRefs(r), ...p } }),
  statusChanged: (r: EventRefs, p: Omit<EventPayload<"status_changed">, "entity">): ChangeSetEvent => ({ type: "status_changed", ...r, payload: { entity: entityOfRefs(r), ...p } }),
  outcomeChanged: (r: EventRefs, p: Omit<EventPayload<"outcome_changed">, "entity">): ChangeSetEvent => ({ type: "outcome_changed", ...r, payload: { entity: entityOfRefs(r), ...p } }),
  fieldChanged: (r: EventRefs, p: Omit<EventPayload<"field_changed">, "entity">): ChangeSetEvent => ({ type: "field_changed", ...r, payload: { entity: entityOfRefs(r), ...p } }),
  fieldConflict: (r: EventRefs, p: { field: string; current: string; incoming: string; source: string }): ChangeSetEvent => ({ type: "field_conflict", ...r, payload: { entity: entityOfRefs(r), ...p } }),
  merged: (r: EventRefs, p: Omit<EventPayload<"merged">, "entity">): ChangeSetEvent => ({ type: "merged", ...r, payload: { entity: entityOfRefs(r), ...p } }),
};

/** An empty ChangeSet (AC-12 expects re-importing an unchanged export to produce one). */
export function emptyChangeSet(engine: ChangeSet["engine"] = "ts"): ChangeSet {
  return {
    version: CHANGESET_VERSION,
    engine,
    accounts: { create: [], update: [] },
    prospects: { create: [], update: [] },
    merges: [],
    aliases: { account: [], prospect: [] },
    reviews: { create: [] },
    tags: { ensure: [], add: [], remove: [] },
    events: [],
    rowRefs: [],
    skippedRows: [],
    summary: {
      rows: 0,
      accountsNew: 0,
      accountsMatched: 0,
      prospectsNew: 0,
      prospectsMatched: 0,
      reviews: 0,
      skipped: 0,
      mergedAccounts: 0,
      mergedProspects: 0,
    },
  };
}

/** True when applying it changes nothing (row references and the summary do not count). */
export function isEmptyChangeSet(cs: ChangeSet): boolean {
  return (
    cs.accounts.create.length + cs.accounts.update.length + cs.prospects.create.length + cs.prospects.update.length +
      cs.merges.length + cs.aliases.account.length + cs.aliases.prospect.length + cs.reviews.create.length +
      cs.tags.ensure.length + cs.tags.add.length + cs.tags.remove.length + cs.events.length ===
    0
  );
}

/** JSON Schema of the ChangeSet (draft 2020-12), the contract for the PY wrapper (B′). */
export function changeSetJsonSchema(): Record<string, unknown> {
  return {
    $id: "https://gtm-system.invalid/changeset.schema.json",
    title: "GTM ChangeSet",
    ...(z.toJSONSchema(ChangeSet, { target: "draft-2020-12" }) as Record<string, unknown>),
  };
}
