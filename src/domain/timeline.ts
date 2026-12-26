// Timeline event registry (SPEC §4.3, PLAN §3.3, D1, D2, D4, D13, D15, M2,
// M3b, M4) and the shared event constructors. Every writer of
// gtm.timeline_events (migration, services, the synthetic seed, the engine's
// ChangeSet) builds events through this module, so the read side (queries,
// status history, campaign windows) can rely on one shape per type.
// Pure module: no I/O. The `type` CHECK constraint of gtm.timeline_events is
// generated from EVENT_TYPES.
import { z } from "zod";
import { ENTITY_KINDS, OUTCOMES, STATUSES } from "./vocab";

const entity = z.enum(ENTITY_KINDS);
const status = z.enum(STATUSES);
const outcome = z.enum(OUTCOMES);
const isoDate = z.iso.date();
/** A field value as stored: text, a date string, a list (Sources, Data flag) or empty. */
/** Longest text a field, note or research body may hold. An Excel cell holds 32,767 characters and PY add_note keeps appending to Notes (PY 588), so the cap sits well above both. */
export const TEXT_MAX = 100_000;

export const FieldValue = z.union([z.string().max(TEXT_MAX), z.array(z.string().max(2_000)).max(500), z.null()]);
export type FieldValue = z.infer<typeof FieldValue>;
const fieldId = z.string().regex(/^[a-z][a-z0-9_]{0,62}$/);
/** Links of notes and research: http(s) only (no javascript:, data:, file: …; G3 security review). */
export const HttpUrl = z.url({ protocol: /^https?$/ }).max(2_000);
const contentHash = z.string().regex(/^[0-9a-f]{64}$/);
const shortText = z.string().min(1).max(500);

/** Payload schema of every event type. Payloads never carry actor, source or time: those are columns. */
export const TIMELINE_PAYLOADS = {
  /**
   * A record came into existence. `status` is its status at that moment; for
   * actor `migration` it is the migration baseline of the status history.
   * Covers SPEC §4.3 `imported` too: a record created by an import is a
   * `created` event whose source is `Import: <file>` and whose import_batch_id is set.
   */
  created: z.strictObject({ entity, status }),
  /** Own status of an account (`own_status`) or status of a prospect changed (D4, setStatus). */
  status_changed: z.strictObject({
    entity,
    from: status.nullable(),
    to: status,
    /** True when an intentional command set it (and locked the field, PLAN §3.4). */
    locked: z.boolean(),
  }),
  outcome_changed: z.strictObject({ entity, from: outcome.nullable(), to: outcome.nullable(), locked: z.boolean() }),
  /** Any other field: manual edit (locked), import fill-in, derived recompute (D2), merge. */
  field_changed: z.strictObject({
    entity,
    field: fieldId,
    from: FieldValue,
    to: FieldValue,
    locked: z.boolean(),
    reason: z.enum(["edit", "import", "derived", "merge"]),
  }),
  /**
   * A source disagrees with the stored (or locked) value (D1, PLAN §3.4).
   * Migration turns each History line into one event; a line that does not
   * parse as `field: "new" (source) khác với "old"` keeps its text in `raw`.
   */
  field_conflict: z.union([
    z.strictObject({
      entity,
      field: z.string().min(1).max(100),
      current: z.string().max(TEXT_MAX),
      incoming: z.string().max(TEXT_MAX),
      source: z.string().max(500),
    }),
    z.strictObject({ entity, raw: z.string().min(1).max(TEXT_MAX) }),
  ]),
  tag_added: z.strictObject({ entity, tagId: z.uuid(), tagName: shortText }),
  tag_removed: z.strictObject({ entity, tagId: z.uuid(), tagName: shortText }),
  /** B (dropped) was merged into this record (kept). Snapshot of B so history stays readable after B is deleted. */
  merged: z.strictObject({
    entity,
    droppedId: z.uuid(),
    droppedKey: z.string().min(1).max(1_000),
    droppedLabel: z.string().max(1_000),
    reason: z.enum(["review", "auto_key", "edit_collision"]),
    reviewId: z.uuid().nullable(),
  }),
  /** Manual note (markdown). Editable and soft-deletable by admins (PLAN M3b notes). */
  note: z.strictObject({ title: z.string().max(300).nullable(), body: z.string().min(1).max(TEXT_MAX), link: HttpUrl.nullable() }),
  /**
   * Research entry (D15). From import: one per row with research content,
   * `origin = import`, `parts` holds the mapped Why now / Signal, Outreach angle
   * and Notes cells. Manual/AI: title + body (+ link). The row's content_hash
   * column is researchContentHash(body).
   */
  research: z.strictObject({
    origin: z.enum(["import", "manual", "ai"]),
    title: z.string().max(300).nullable(),
    body: z.string().min(1).max(TEXT_MAX),
    link: HttpUrl.nullable(),
    parts: z
      .strictObject({
        why_now_signal: z.string().max(TEXT_MAX).nullable(),
        outreach_angle: z.string().max(TEXT_MAX).nullable(),
        notes: z.string().max(TEXT_MAX).nullable(),
      })
      .nullable(),
  }),
  /** setNextAction: text and due date together; locks both (PLAN §3.4). */
  next_action_set: z.strictObject({
    entity,
    from: z.strictObject({ text: z.string().max(5_000).nullable(), due: isoDate.nullable() }),
    to: z.strictObject({ text: z.string().max(5_000).nullable(), due: isoDate.nullable() }),
    locked: z.boolean(),
  }),
  /** unlockField (PLAN M3b). Locking is recorded on the change event (`locked: true`). */
  field_unlocked: z.strictObject({ entity, field: fieldId }),
  /**
   * A person's note / research entry was edited or soft-deleted (services/notes,
   * G3 security review): which entry, and the content hash it had before — the
   * entry itself keeps the text, the event carries none.
   */
  note_edited: z.strictObject({ kind: z.enum(["note", "research"]), entryId: z.uuid(), previousContentHash: contentHash }),
  note_deleted: z.strictObject({ kind: z.enum(["note", "research"]), entryId: z.uuid(), previousContentHash: contentHash }),
} as const;

export type EventType = keyof typeof TIMELINE_PAYLOADS;
export const EVENT_TYPES = Object.keys(TIMELINE_PAYLOADS) as EventType[];
export type EventPayload<T extends EventType> = z.infer<(typeof TIMELINE_PAYLOADS)[T]>;

/** Automatic events cannot be edited or deleted; only `note` and manual `research` can (SPEC §4.3, PLAN M3b notes). */
export const EDITABLE_TYPES = ["note", "research"] as const satisfies readonly EventType[];

/** `{ type, payload }` validated as a discriminated union. */
export const TypedPayload = z.discriminatedUnion(
  "type",
  EVENT_TYPES.map((t) => z.strictObject({ type: z.literal(t), payload: TIMELINE_PAYLOADS[t] })) as unknown as [
    z.ZodObject<{ type: z.ZodLiteral<EventType>; payload: z.ZodType }>,
    ...z.ZodObject<{ type: z.ZodLiteral<EventType>; payload: z.ZodType }>[],
  ],
);

// ---- actor and source label ----

/** `user:<uuid>`, `migration`, or `ai:<client>` (Phase 2). The display name is looked up when reading. */
export const Actor = z.string().regex(/^(migration|user:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|ai:[a-z0-9][a-z0-9._-]{0,39})$/);
export type ActorString = z.infer<typeof Actor>;

export const actors = {
  user: (userId: string): ActorString => Actor.parse(`user:${userId}`),
  migration: "migration" as ActorString,
  ai: (client: string): ActorString => Actor.parse(`ai:${client}`),
};

export function isMigrationActor(actor: string): boolean {
  return actor === "migration";
}

/** Non-empty source label (AC-6): `Manual`, `Import: <file>`, `Migration`, `AI: <name>`. */
export const SourceLabel = z.string().trim().min(1).max(500);

export const sourceLabels = {
  manual: "Manual",
  migration: "Migration",
  import: (fileName: string) => SourceLabel.parse(`Import: ${fileName}`),
  ai: (client: string) => SourceLabel.parse(`AI: ${client}`),
};

// ---- event rows ----

export type EventContext = {
  actor: ActorString;
  sourceLabel: string;
  importBatchId?: string | null;
  /** Defaults to the database's now() when omitted. */
  at?: Date;
};

export type EventTarget = { accountId: string; prospectId?: string | null };

/** One row of gtm.timeline_events, ready to insert (id and created_at default in the database). */
export type TimelineEventInput<T extends EventType = EventType> = {
  type: T;
  accountId: string;
  prospectId: string | null;
  payload: EventPayload<T>;
  sourceLabel: string;
  importBatchId: string | null;
  actor: ActorString;
  createdAt?: Date;
  contentHash?: string | null;
};

const EventContextSchema = z.strictObject({
  actor: Actor,
  sourceLabel: SourceLabel,
  importBatchId: z.uuid().nullable().optional(),
  at: z.date().optional(),
});
const EventTargetSchema = z.strictObject({ accountId: z.uuid(), prospectId: z.uuid().nullable().optional() });

/** Generic constructor: validates context, target and payload. */
export function makeEvent<T extends EventType>(
  type: T,
  ctx: EventContext,
  target: EventTarget,
  payload: EventPayload<T>,
  extra: { contentHash?: string | null } = {},
): TimelineEventInput<T> {
  const c = EventContextSchema.parse(ctx);
  const t = EventTargetSchema.parse(target);
  const p = TIMELINE_PAYLOADS[type].parse(payload) as EventPayload<T>;
  const entityOf = (p as { entity?: string }).entity;
  if (entityOf === "prospect" && !t.prospectId) throw new Error(`${type}: a prospect event needs prospectId`);
  if (entityOf === "account" && t.prospectId) throw new Error(`${type}: an account event must not carry prospectId`);
  if (type !== "research" && extra.contentHash) throw new Error("content_hash is only for research events");
  if (type === "research" && !extra.contentHash) throw new Error("research events need a content_hash");
  return {
    type,
    accountId: t.accountId,
    prospectId: t.prospectId ?? null,
    payload: p,
    sourceLabel: c.sourceLabel,
    importBatchId: c.importBatchId ?? null,
    actor: c.actor,
    ...(c.at ? { createdAt: c.at } : {}),
    ...(type === "research" ? { contentHash: extra.contentHash! } : {}),
  };
}

const entityOfTarget = (t: EventTarget) => (t.prospectId ? "prospect" : "account") as "account" | "prospect";

/** Typed constructors, one per event type. `entity` is derived from the target. */
export const events = {
  created: (ctx: EventContext, t: EventTarget, p: { status: EventPayload<"created">["status"] }) =>
    makeEvent("created", ctx, t, { entity: entityOfTarget(t), ...p }),
  statusChanged: (ctx: EventContext, t: EventTarget, p: Omit<EventPayload<"status_changed">, "entity">) =>
    makeEvent("status_changed", ctx, t, { entity: entityOfTarget(t), ...p }),
  outcomeChanged: (ctx: EventContext, t: EventTarget, p: Omit<EventPayload<"outcome_changed">, "entity">) =>
    makeEvent("outcome_changed", ctx, t, { entity: entityOfTarget(t), ...p }),
  fieldChanged: (ctx: EventContext, t: EventTarget, p: Omit<EventPayload<"field_changed">, "entity">) =>
    makeEvent("field_changed", ctx, t, { entity: entityOfTarget(t), ...p }),
  fieldConflict: (
    ctx: EventContext,
    t: EventTarget,
    p: { field: string; current: string; incoming: string; source: string } | { raw: string },
  ) => makeEvent("field_conflict", ctx, t, { entity: entityOfTarget(t), ...p } as EventPayload<"field_conflict">),
  tagAdded: (ctx: EventContext, t: EventTarget, p: { tagId: string; tagName: string }) =>
    makeEvent("tag_added", ctx, t, { entity: entityOfTarget(t), ...p }),
  tagRemoved: (ctx: EventContext, t: EventTarget, p: { tagId: string; tagName: string }) =>
    makeEvent("tag_removed", ctx, t, { entity: entityOfTarget(t), ...p }),
  merged: (ctx: EventContext, t: EventTarget, p: Omit<EventPayload<"merged">, "entity">) =>
    makeEvent("merged", ctx, t, { entity: entityOfTarget(t), ...p }),
  note: (ctx: EventContext, t: EventTarget, p: EventPayload<"note">) => makeEvent("note", ctx, t, p),
  research: (ctx: EventContext, t: EventTarget, p: EventPayload<"research">, contentHash: string) =>
    makeEvent("research", ctx, t, p, { contentHash }),
  nextActionSet: (ctx: EventContext, t: EventTarget, p: Omit<EventPayload<"next_action_set">, "entity">) =>
    makeEvent("next_action_set", ctx, t, { entity: entityOfTarget(t), ...p }),
  fieldUnlocked: (ctx: EventContext, t: EventTarget, p: { field: string }) =>
    makeEvent("field_unlocked", ctx, t, { entity: entityOfTarget(t), ...p }),
  noteEdited: (ctx: EventContext, t: EventTarget, p: EventPayload<"note_edited">) => makeEvent("note_edited", ctx, t, p),
  noteDeleted: (ctx: EventContext, t: EventTarget, p: EventPayload<"note_deleted">) => makeEvent("note_deleted", ctx, t, p),
};

// ---- History lines (D1, migration) ----

/** PY add_hist (583): `{field}: "{new}" ({src}) khác với "{old}"`. */
const HIST_LINE = /^(.+?): "([\s\S]*)" \(([^()]*(?:\([^()]*\)[^()]*)*)\) khác với "([\s\S]*)"$/;

/** Parses one History line; returns `{ raw }` when it does not follow the PY format. */
export function parseHistoryLine(line: string): { field: string; current: string; incoming: string; source: string } | { raw: string } {
  const m = HIST_LINE.exec(line);
  if (!m) return { raw: line };
  return { field: m[1]!, incoming: m[2]!, source: m[3]!, current: m[4]! };
}

/** Inverse of parseHistoryLine (export of the History column, M6). */
export function formatHistoryLine(p: { field: string; current: string; incoming: string; source: string } | { raw: string }): string {
  if ("raw" in p) return p.raw;
  return `${p.field}: "${p.incoming}" (${p.source}) khác với "${p.current}"`;
}
