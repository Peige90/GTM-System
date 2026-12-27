// services/accounts and services/prospects (PLAN M3b): intentional edits of one
// record. Every command locks the field it sets (PLAN §3.4) and writes one event.
//   updateFields  any lockable field except status / outcome / next action (they
//                 have their own commands); runs the engine (editFields) on the
//                 Snapshot so a key change is finalized like an import, with the
//                 D13 two steps: step 1 writes nothing and returns KEY_COLLISION
//                 when the edit (or a prospect key it cascades to) collides; step 2
//                 confirms the merge(s) with the data_version of step 1 (STALE
//                 when it moved) and writes the patch, the merges and the re-applied
//                 patch on the record kept, in one transaction.
//   setStatus     own_status (account) / status (prospect), locked; Last touch =
//                 today (SPEC §4.1: a status set from the UI or MCP touches);
//                 the D3 Outcome defaults follow at once (not left to finalize).
//   setOutcome, setNextAction (text + due, both locked), unlockField.
// Every write holds the business write lock and raises data_version.
import { sql } from "drizzle-orm";
import { stripControl } from "../../domain/text";
import { z } from "zod";
import { ACCOUNT_LOCKABLE, PROSPECT_LOCKABLE } from "../../domain/fields";
import { editFields, type KeyCollision } from "../../domain/engine/index";
import { DomainError } from "../../domain/errors";
import { isIsoDate } from "../../domain/time";
import { events as E, TEXT_MAX, type TimelineEventInput } from "../../domain/timeline";
import { OUTCOMES, STATUSES, type Outcome, type Status } from "../../domain/vocab";
import { applyChangeSet, insertEvents } from "./apply";
import { NoWrite, type ServiceCtx, type Tx, actorOf, nowOf, sourceOf, textArray, todayOf, tzOf, withWriteLock } from "./context";
import { recomputeRollup } from "./rollup";
import { ACCOUNT_COLUMNS, PROSPECT_COLUMNS, loadSnapshot } from "./snapshot";

export type Entity = "account" | "prospect";

/** Fields with their own command (status, outcome, next action) are not edited through updateFields. */
const OWN_COMMAND = new Set(["own_status", "status", "outcome", "next_action", "next_action_due"]);
const EDITABLE = { account: ACCOUNT_LOCKABLE.filter((f) => !OWN_COMMAND.has(f)), prospect: PROSPECT_LOCKABLE.filter((f) => !OWN_COMMAND.has(f)) };
const DATE_FIELDS = new Set([...ACCOUNT_COLUMNS, ...PROSPECT_COLUMNS].filter((f) => f.kind === "date").map((f) => f.id));

const Id = z.uuid();
const Value = z.string().max(TEXT_MAX).transform(stripControl).nullable();

export function parsePatch(entity: Entity, patch: unknown): Record<string, string | null> {
  const allowed = new Set<string>(EDITABLE[entity]);
  const parsed = z.record(z.string(), Value).safeParse(patch);
  if (!parsed.success) throw new DomainError("VALIDATION", "Invalid field values.");
  const out: Record<string, string | null> = {};
  for (const [k, v] of Object.entries(parsed.data)) {
    if (!allowed.has(k)) throw new DomainError("VALIDATION", "Field cannot be edited here.", { field: k });
    const t = v === null ? null : v.trim() || null;
    if (t !== null && DATE_FIELDS.has(k) && !isIsoDate(t)) throw new DomainError("VALIDATION", "Dates are YYYY-MM-DD.", { field: k });
    out[k] = t;
  }
  if (!Object.keys(out).length) throw new DomainError("VALIDATION", "Nothing to change.");
  return out;
}

export type UpdateResult = { kind: "updated"; dataVersion: number; mergedInto: string | null } | KeyCollision;

export type UpdateOptions = {
  /** D13 step 2: the record the edit collides with (KEY_COLLISION.withId). */
  confirmMergeWith?: string;
  /** D13 step 2: prospects of KEY_COLLISION.prospects to merge (their `id`). */
  confirmProspectMerges?: readonly string[];
  /** D13 step 2: KEY_COLLISION.dataVersion. */
  expectedDataVersion?: number;
};

/** updateFields (D13). Step 1 returns KEY_COLLISION and writes nothing; step 2 confirms. */
export async function updateFields(ctx: ServiceCtx, entity: Entity, id: string, patchInput: unknown, opts: UpdateOptions = {}): Promise<UpdateResult> {
  const recordId = Id.parse(id);
  const patch = parsePatch(entity, patchInput);
  const confirming = opts.confirmMergeWith !== undefined || (opts.confirmProspectMerges?.length ?? 0) > 0;
  if (confirming && opts.expectedDataVersion === undefined) throw new DomainError("VALIDATION", "Confirming a merge needs the data version of step 1.");
  return withWriteLock<UpdateResult>(ctx, async (tx, current) => {
    if (confirming && opts.expectedDataVersion !== current) throw new DomainError("STALE", "The data changed since the merge was proposed; check again.", { dataVersion: current });
    const snapshot = await loadSnapshot(tx);
    const out = editFields(entity, recordId, patch, { confirmMergeWith: opts.confirmMergeWith, confirmProspectMerges: opts.confirmProspectMerges }, { snapshot, sourceLabel: sourceOf(ctx), clock: { now: () => nowOf(ctx) }, timeZone: tzOf(ctx), mode: "standard" });
    if ("kind" in out) return new NoWrite(out);
    await applyChangeSet(tx, out, { actor: actorOf(ctx), sourceLabel: sourceOf(ctx), importBatchId: null, at: nowOf(ctx) });
    const merged = out.merges.find((m) => m.drop === recordId);
    return { kind: "updated" as const, dataVersion: current + 1, mergedInto: merged ? merged.keep : null };
  });
}

type Rec = { id: string; account_id: string; locked_fields: string[]; [k: string]: unknown };

async function lockRecord(tx: Tx, entity: Entity, id: string, cols: string): Promise<Rec> {
  const table = sql.raw(entity === "account" ? "gtm.accounts" : "gtm.prospects");
  const accountCol = sql.raw(entity === "account" ? "id" : "account_id");
  const { rows } = await tx.execute<Rec>(sql`SELECT id, ${accountCol} AS account_id, locked_fields, ${sql.raw(cols)} FROM ${table} WHERE id = ${Id.parse(id)} FOR UPDATE`);
  if (!rows[0]) throw new DomainError("NOT_FOUND", "Record not found.", { entity });
  return rows[0];
}

const withLock = (locked: readonly string[], ...fields: string[]) => [...new Set([...locked, ...fields])].sort();
const target = (entity: Entity, r: Rec) => (entity === "account" ? { accountId: r.id } : { accountId: r.account_id, prospectId: r.id });

/** setStatus: locks the status, sets Last touch = today, one status_changed event; rollup. */
export async function setStatus(ctx: ServiceCtx, entity: Entity, id: string, statusInput: unknown): Promise<{ changed: boolean }> {
  const status = z.enum(STATUSES).parse(statusInput) as Status;
  return withWriteLock<{ changed: boolean }>(ctx, async (tx) => {
    const col = entity === "account" ? "own_status" : "status";
    const touchCol = entity === "account" ? "own_last_touch" : "last_touch";
    const r = await lockRecord(tx, entity, id, `${col} AS s, ${touchCol}::text AS lt`);
    if (r.s === status) return new NoWrite({ changed: false });
    const today = todayOf(ctx);
    const ev = { actor: actorOf(ctx), sourceLabel: sourceOf(ctx), at: nowOf(ctx) };
    const rows: TimelineEventInput[] = [E.statusChanged(ev, target(entity, r), { from: r.s as Status, to: status, locked: true })];
    if (r.lt !== today) rows.push(E.fieldChanged(ev, target(entity, r), { field: touchCol, from: (r.lt as string | null) ?? null, to: today, locked: false, reason: "edit" }));
    const table = sql.raw(entity === "account" ? "gtm.accounts" : "gtm.prospects");
    await tx.execute(sql`UPDATE ${table} SET ${sql.raw(col)} = ${status}, ${sql.raw(touchCol)} = ${today}::date, locked_fields = ${textArray(withLock(r.locked_fields, col))}, updated_at = now() WHERE id = ${r.id}`);
    await insertEvents(tx, rows);
    await recomputeRollup(tx, [r.account_id]);
    await outcomeDefaults(tx, ev, r.account_id, entity === "prospect" ? r.id : null);
    return { changed: true };
  });
}

/**
 * D3 (PLAN §3.4, PY 816-817 / 831) right after a status change, so the next
 * finalize finds nothing to derive: an unlocked empty Outcome becomes Open (status
 * above Target) or Not started; an unlocked account Outcome "Not started" becomes
 * Open once the account's rolled-up status is above Target. One outcome_changed
 * (not locked) per change.
 */
async function outcomeDefaults(tx: Tx, ev: { actor: TimelineEventInput["actor"]; sourceLabel: string; at: Date }, accountId: string, prospectId: string | null): Promise<void> {
  const out: TimelineEventInput[] = [];
  if (prospectId) {
    const { rows } = await tx.execute<{ status: string; outcome: string | null; locked_fields: string[] }>(sql`SELECT status, outcome, locked_fields FROM gtm.prospects WHERE id = ${prospectId}`);
    const p = rows[0]!;
    if (!p.outcome && !p.locked_fields.includes("outcome")) {
      const to = p.status !== "Target" ? "Open" : "Not started";
      await tx.execute(sql`UPDATE gtm.prospects SET outcome = ${to} WHERE id = ${prospectId}`);
      out.push(E.outcomeChanged(ev, { accountId, prospectId }, { from: null, to, locked: false }));
    }
  }
  const { rows } = await tx.execute<{ status: string; outcome: string | null; locked_fields: string[] }>(sql`SELECT status, outcome, locked_fields FROM gtm.accounts WHERE id = ${accountId}`);
  const a = rows[0]!;
  if (!a.locked_fields.includes("outcome")) {
    const to = !a.outcome ? (a.status !== "Target" ? "Open" : "Not started") : a.outcome === "Not started" && a.status !== "Target" ? "Open" : null;
    if (to) {
      await tx.execute(sql`UPDATE gtm.accounts SET outcome = ${to} WHERE id = ${accountId}`);
      out.push(E.outcomeChanged(ev, { accountId }, { from: (a.outcome as Outcome | null) ?? null, to, locked: false }));
    }
  }
  await insertEvents(tx, out);
}

/** setOutcome: locks the outcome (D3: finalize never overwrites it again). */
export async function setOutcome(ctx: ServiceCtx, entity: Entity, id: string, outcomeInput: unknown): Promise<{ changed: boolean }> {
  const outcome = z.enum(OUTCOMES).nullable().parse(outcomeInput) as Outcome | null;
  return withWriteLock<{ changed: boolean }>(ctx, async (tx) => {
    const r = await lockRecord(tx, entity, id, "outcome AS o");
    if ((r.o ?? null) === outcome && r.locked_fields.includes("outcome")) return new NoWrite({ changed: false });
    const table = sql.raw(entity === "account" ? "gtm.accounts" : "gtm.prospects");
    await tx.execute(sql`UPDATE ${table} SET outcome = ${outcome}, locked_fields = ${textArray(withLock(r.locked_fields, "outcome"))}, updated_at = now() WHERE id = ${r.id}`);
    await insertEvents(tx, [E.outcomeChanged({ actor: actorOf(ctx), sourceLabel: sourceOf(ctx), at: nowOf(ctx) }, target(entity, r), { from: (r.o as Outcome | null) ?? null, to: outcome, locked: true })]);
    return { changed: true };
  });
}

const NextAction = z.strictObject({ text: z.string().max(5_000).nullable(), due: z.iso.date().nullable() });

/** setNextAction: text and due date together, both locked (PLAN §3.4). */
export async function setNextAction(ctx: ServiceCtx, entity: Entity, id: string, input: unknown): Promise<{ changed: boolean }> {
  const next = NextAction.parse(input);
  const text = next.text?.trim() || null;
  return withWriteLock<{ changed: boolean }>(ctx, async (tx) => {
    const r = await lockRecord(tx, entity, id, "next_action AS t, next_action_due::text AS d");
    const table = sql.raw(entity === "account" ? "gtm.accounts" : "gtm.prospects");
    await tx.execute(sql`UPDATE ${table} SET next_action = ${text}, next_action_due = ${next.due}::date, locked_fields = ${textArray(withLock(r.locked_fields, "next_action", "next_action_due"))}, updated_at = now() WHERE id = ${r.id}`);
    await insertEvents(tx, [
      E.nextActionSet({ actor: actorOf(ctx), sourceLabel: sourceOf(ctx), at: nowOf(ctx) }, target(entity, r), {
        from: { text: (r.t as string | null) ?? null, due: (r.d as string | null) ?? null },
        to: { text, due: next.due },
        locked: true,
      }),
    ]);
    return { changed: true };
  });
}

/** unlockField: imports and merges may change the field again. */
export async function unlockField(ctx: ServiceCtx, entity: Entity, id: string, fieldInput: unknown): Promise<{ changed: boolean }> {
  const field = z.enum((entity === "account" ? ACCOUNT_LOCKABLE : PROSPECT_LOCKABLE) as [string, ...string[]]).parse(fieldInput);
  return withWriteLock<{ changed: boolean }>(ctx, async (tx) => {
    const r = await lockRecord(tx, entity, id, "1 AS one");
    if (!r.locked_fields.includes(field)) return new NoWrite({ changed: false });
    const table = sql.raw(entity === "account" ? "gtm.accounts" : "gtm.prospects");
    await tx.execute(sql`UPDATE ${table} SET locked_fields = ${textArray(r.locked_fields.filter((f) => f !== field))}, updated_at = now() WHERE id = ${r.id}`);
    await insertEvents(tx, [E.fieldUnlocked({ actor: actorOf(ctx), sourceLabel: sourceOf(ctx), at: nowOf(ctx) }, target(entity, r), { field })]);
    return { changed: true };
  });
}
