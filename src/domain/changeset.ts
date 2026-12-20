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
import { TIMELINE_PAYLOADS, EVENT_TYPES, type EventType } from "./timeline";
import { ENTITY_KINDS } from "./vocab";

/*
 * What applyChangeSet (M3b, gate G3) DERIVES from `merges[]` — there are no
 * separate review/alias/move operations in a ChangeSet, so G3 must not invent them.
 * For each merge "drop B into keep A", in one transaction, before B is deleted:
 *  - pending merge_reviews that point at B become `superseded`;
 *  - "No" decisions of B move to A; self-pairs (A, A) and pairs A already has are dropped (ON CONFLICT DO NOTHING);
 *  - key(B) and every alias of B become aliases of A (prospects: B's LinkedIn/email when they differ, D16);
 *    an alias already owned by another record C stays with C and yields a review A–C (PLAN §3.3);
 *  - prospects, deals, tags and timeline events of B move to A; a research entry duplicated on A
 *    (same account, prospect, content hash) gets `superseded_by` the older one and its research_sources move (D15);
 *  - locked_fields(A) := locked_fields(A) ∪ locked_fields(B) (PLAN §3.4).
 * RESTRICT foreign keys make a forgotten move fail loudly at B's delete.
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

export const ChangeSetEvent = z.discriminatedUnion(
  "type",
  EVENT_TYPES.map((t) =>
    z.strictObject({
      type: z.literal(t),
      accountRef: AccountRef,
      prospectRef: ProspectRef.nullable(),
      payload: TIMELINE_PAYLOADS[t],
    }),
  ) as unknown as [z.ZodObject<{ type: z.ZodLiteral<EventType> }>, ...z.ZodObject<{ type: z.ZodLiteral<EventType> }>[]],
);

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
   * the record kept). `row` is the index in the rows given to ingestRecords.
   */
  rowRefs: z.array(z.strictObject({ row: z.int().nonnegative(), accountRef: AccountRef, prospectRef: ProspectRef.nullable() })),
  /** Rows not ingested, with a reason code and no data value (D14). */
  skippedRows: z.array(z.strictObject({ row: z.int().nonnegative(), reason: z.enum(["missing_company"]) })),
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
