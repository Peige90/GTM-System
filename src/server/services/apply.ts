// applyChangeSet (PLAN M3b, gate G3): writes one engine ChangeSet inside the
// caller's transaction (services hold the write lock; migrate-excel its own
// transaction). Natural keys are DEFERRABLE INITIALLY DEFERRED, so renames and
// merges need no statement order; a real collision fails at COMMIT (23505 →
// DUPLICATE_KEY in services/context.ts).
//
// What it does, in order (src/domain/changeset.ts header is the contract):
//  1. temporary ids (`tmp:acc:<n>`, `tmp:pro:<n>`) get uuids; tags are ensured;
//  2. creates and updates, set-based (jsonb_to_recordset), field id = column;
//  3. merges[] — derived, never listed in the ChangeSet: for every record B
//     dropped into A (resolved through chains), before B is deleted:
//     pending reviews of B → superseded; "No" reviews of B move to A (self pairs
//     and pairs A already has are left on B, which nulls them); B's EXISTING
//     alias rows are re-pointed to A (applyChangeSet never derives an alias,
//     not even key(B)); prospects, deals, tags and timeline move to A; a
//     research entry duplicated on A gets `superseded_by` the older one and its
//     research_sources move (D15); locked_fields(A) ∪= locked_fields(B); a tag
//     that one side has from Excel while the other has a tag_added keeps its
//     Excel entry through a tag_added by `migration` at the migration time
//     (campaign-sql.ts); then B is deleted (RESTRICT FKs fail loudly if a move
//     was forgotten);
//  4. new aliases (all explicit in `aliases`): an alias another record owns, or
//     another record's live key / LinkedIn / email, is not written; the pair goes
//     to review instead (PLAN §3.3, D16);
//  5. reviews, tag links (with tag_added / tag_removed events), events, rollup.
// No `server-only`: migrate-excel (Mac script) uses it.
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { ChangeSet, type ChangeSetEvent } from "../../domain/changeset";
import { D16_ALIAS_TAKEN_WHY } from "../../domain/engine/db";
import type { FieldDef } from "../../domain/fields";
import { liKey } from "../../domain/keys";
import { pySlice } from "../../domain/normalize";
import { type ActorString, type EventContext, type TimelineEventInput, events as E, makeEvent, sourceLabels } from "../../domain/timeline";
import * as schema from "../db/schema";
import { type Tx, inSequence, jsonParam, textArray, uuidArray } from "./context";
import { recomputeRollup } from "./rollup";
import { ACCOUNT_COLUMNS, PROSPECT_COLUMNS } from "./snapshot";

export type ApplyContext = {
  actor: ActorString;
  sourceLabel: string;
  importBatchId: string | null;
  /** Time of the events and reviews; the database's now() when omitted. */
  at?: Date;
};

export type ApplyResult = {
  /** Resolves a ChangeSet reference (uuid or temporary id) to the uuid written, following merges. */
  accountId(ref: string): string;
  prospectId(ref: string): string;
  /** Accounts whose rows or children changed (rollup recomputed). */
  touchedAccounts: ReadonlySet<string>;
  counts: {
    accountsCreated: number;
    accountsUpdated: number;
    prospectsCreated: number;
    prospectsUpdated: number;
    accountsMerged: number;
    prospectsMerged: number;
    aliasesAdded: number;
    aliasConflictReviews: number;
    reviewsCreated: number;
    tagsAdded: number;
    tagsRemoved: number;
    events: number;
  };
};

/** Reason of the review an alias conflict creates (account side; D16 has its own, shared with the engine). */
export const ALIAS_TAKEN_WHY = "Key phụ của bản ghi đã gộp đang thuộc account khác";

const CHUNK = 1_000;
const camel = (id: string) => id.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());
type Values = Record<string, string | null | string[]>;

function chunked<T>(rows: readonly T[], n = CHUNK): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < rows.length; i += n) out.push(rows.slice(i, i + n));
  return out;
}

/** SET list of a set-based update: a field is written only when the JSON row carries it. Constants only. */
function setList(defs: readonly FieldDef[]): string {
  return defs
    .map((f) => {
      const v = f.kind === "list" ? `ARRAY(SELECT jsonb_array_elements_text(u.d->'${f.id}'))` : f.kind === "date" ? `(u.d->>'${f.id}')::date` : `u.d->>'${f.id}'`;
      return `${f.id} = CASE WHEN u.d ? '${f.id}' THEN ${v} ELSE t.${f.id} END`;
    })
    .join(",\n  ");
}
const ACCOUNT_SET = sql.raw(setList(ACCOUNT_COLUMNS));
const PROSPECT_SET = sql.raw(setList(PROSPECT_COLUMNS));

function insertValues(defs: readonly FieldDef[], fields: Values): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const f of defs) {
    const v = fields[f.id];
    if (v === undefined) continue;
    out[camel(f.id)] = f.kind === "list" ? (Array.isArray(v) ? v : []) : v;
  }
  return out;
}

export async function applyChangeSet(tx: Tx, input: ChangeSet, ctx: ApplyContext): Promise<ApplyResult> {
  const cs = ChangeSet.parse(input);
  const at = ctx.at ?? new Date();
  const evCtx: EventContext = { actor: ctx.actor, sourceLabel: ctx.sourceLabel, importBatchId: ctx.importBatchId, at };
  const counts: ApplyResult["counts"] = {
    accountsCreated: cs.accounts.create.length,
    accountsUpdated: cs.accounts.update.length,
    prospectsCreated: cs.prospects.create.length,
    prospectsUpdated: cs.prospects.update.length,
    accountsMerged: 0,
    prospectsMerged: 0,
    aliasesAdded: 0,
    aliasConflictReviews: 0,
    reviewsCreated: 0,
    tagsAdded: 0,
    tagsRemoved: 0,
    events: 0,
  };
  const touched = new Set<string>();

  // ---- 1. ids
  const tmp = new Map<string, string>();
  for (const a of cs.accounts.create) tmp.set(a.ref, randomUUID());
  for (const p of cs.prospects.create) tmp.set(p.ref, randomUUID());
  const accDrop = new Map<string, string>();
  const proDrop = new Map<string, string>();
  for (const m of cs.merges) (m.entity === "account" ? accDrop : proDrop).set(resolveTmp(m.drop), resolveTmp(m.keep));
  function resolveTmp(ref: string): string {
    const id = ref.startsWith("tmp:") ? tmp.get(ref) : ref;
    if (!id) throw new Error("ChangeSet references an unknown temporary id");
    return id;
  }
  const follow = (m: Map<string, string>, id: string) => {
    let x = id;
    for (let i = 0; m.has(x) && i <= m.size; i++) x = m.get(x)!;
    return x;
  };
  const accountId = (ref: string) => follow(accDrop, resolveTmp(ref));
  const prospectId = (ref: string) => follow(proDrop, resolveTmp(ref));

  // ---- 2. creates and updates
  const newAccounts = cs.accounts.create.map((a) => {
    const id = tmp.get(a.ref)!;
    touched.add(id);
    const own = (a.fields.own_status as string | undefined) ?? "Target";
    return { ...insertValues(ACCOUNT_COLUMNS, a.fields as Values), id, accountKey: a.key, seq: a.seq, ownStatus: own, status: own, lockedFields: a.lockedFields };
  });
  for (const part of chunked(newAccounts, 500)) await tx.insert(schema.accounts).values(part as (typeof schema.accounts.$inferInsert)[]);
  if (cs.accounts.update.length) {
    for (const part of chunked(cs.accounts.update)) {
      const rows = part.map((u) => ({ id: u.id, k: u.key ?? null, d: u.set, l: u.lockedFields ?? null }));
      await tx.execute(sql`
        UPDATE gtm.accounts t SET
          ${ACCOUNT_SET},
          account_key = coalesce(u.k, t.account_key),
          locked_fields = CASE WHEN u.l IS NULL THEN t.locked_fields ELSE ARRAY(SELECT jsonb_array_elements_text(u.l)) END,
          updated_at = now()
        FROM jsonb_to_recordset(${jsonParam(rows)}) AS u(id uuid, k text, d jsonb, l jsonb)
        WHERE t.id = u.id`);
      for (const u of part) touched.add(u.id);
    }
  }
  const newProspects = cs.prospects.create.map((p) => {
    const accId = accountId(p.accountRef);
    touched.add(accId);
    return { ...insertValues(PROSPECT_COLUMNS, p.fields as Values), id: tmp.get(p.ref)!, prospectKey: p.key, accountId: accId, seq: p.seq, lockedFields: p.lockedFields };
  });
  for (const part of chunked(newProspects, 500)) await tx.insert(schema.prospects).values(part as (typeof schema.prospects.$inferInsert)[]);
  if (cs.prospects.update.length) {
    const ids = cs.prospects.update.map((u) => u.id);
    const before = await tx.execute<{ account_id: string }>(sql`SELECT DISTINCT account_id FROM gtm.prospects WHERE id = ANY(${uuidArray(ids)})`);
    for (const r of before.rows) touched.add(r.account_id);
    for (const part of chunked(cs.prospects.update)) {
      const rows = part.map((u) => ({ id: u.id, k: u.key ?? null, acc: u.accountRef ? accountId(u.accountRef) : null, d: u.set, l: u.lockedFields ?? null }));
      for (const r of rows) if (r.acc) touched.add(r.acc);
      await tx.execute(sql`
        UPDATE gtm.prospects t SET
          ${PROSPECT_SET},
          prospect_key = coalesce(u.k, t.prospect_key),
          account_id = coalesce(u.acc, t.account_id),
          locked_fields = CASE WHEN u.l IS NULL THEN t.locked_fields ELSE ARRAY(SELECT jsonb_array_elements_text(u.l)) END,
          updated_at = now()
        FROM jsonb_to_recordset(${jsonParam(rows)}) AS u(id uuid, k text, acc uuid, d jsonb, l jsonb)
        WHERE t.id = u.id`);
    }
  }

  // ---- 3. merges (accounts, then prospects), set-based over the final keep of each drop
  const accountPairs = [...accDrop.keys()].map((drop) => ({ drop, keep: follow(accDrop, drop) }));
  if (accountPairs.length) {
    counts.accountsMerged = accountPairs.length;
    for (const p of accountPairs) touched.add(p.keep);
    await mergeRecords(tx, "account", accountPairs, at);
  }
  const prospectPairs = [...proDrop.keys()].map((drop) => ({ drop, keep: follow(proDrop, drop) }));
  if (prospectPairs.length) {
    counts.prospectsMerged = prospectPairs.length;
    const accs = await tx.execute<{ account_id: string }>(sql`SELECT DISTINCT account_id FROM gtm.prospects WHERE id = ANY(${uuidArray(prospectPairs.flatMap((p) => [p.keep, p.drop]))})`);
    for (const r of accs.rows) touched.add(r.account_id);
    await mergeRecords(tx, "prospect", prospectPairs, at);
  }

  // ---- 4. new aliases
  const reviews: ReviewRow[] = [];
  if (cs.aliases.account.length) {
    const wanted = cs.aliases.account.map((a) => ({ key: a.aliasKey, owner: accountId(a.accountRef), reason: a.reason }));
    const keys = wanted.map((w) => w.key);
    const [taken, live] = await inSequence([
      () => tx.execute<{ alias_key: string; account_id: string }>(sql`SELECT alias_key, account_id FROM gtm.account_aliases WHERE alias_key = ANY(${textArray(keys)})`),
      () => tx.execute<{ account_key: string; id: string }>(sql`SELECT account_key, id FROM gtm.accounts WHERE account_key = ANY(${textArray(keys)})`),
    ]);
    const aliasOwner = new Map(taken.rows.map((r) => [r.alias_key, r.account_id]));
    const keyOwner = new Map(live.rows.map((r) => [r.account_key, r.id]));
    const rows: { alias_key: string; account_id: string; reason: string | null }[] = [];
    for (const w of wanted) {
      const other = [keyOwner.get(w.key), aliasOwner.get(w.key)].find((x) => x !== undefined && x !== w.owner);
      if (other) reviews.push({ kind: "account", a: w.owner, b: other, reason: ALIAS_TAKEN_WHY });
      else if (aliasOwner.get(w.key) !== w.owner && keyOwner.get(w.key) !== w.owner && !rows.some((r) => r.alias_key === w.key)) rows.push({ alias_key: w.key, account_id: w.owner, reason: w.reason });
    }
    if (rows.length) {
      const res = await tx.execute(sql`
        INSERT INTO gtm.account_aliases (alias_key, account_id, reason, created_at)
        SELECT u.alias_key, u.account_id, u.reason, ${at} FROM jsonb_to_recordset(${jsonParam(rows)}) AS u(alias_key text, account_id uuid, reason text)
        ON CONFLICT DO NOTHING`);
      counts.aliasesAdded += res.rowCount ?? 0;
    }
  }
  if (cs.aliases.prospect.length) {
    const wanted = cs.aliases.prospect.map((a) => ({ kind: a.kind, value: a.value, owner: prospectId(a.prospectRef) }));
    const [taken, liveEmail, liveLi] = await inSequence([
      () => tx.execute<{ kind: string; value: string; prospect_id: string }>(sql`
        SELECT kind, value, prospect_id FROM gtm.prospect_aliases WHERE (kind || ':' || value) = ANY(${textArray(wanted.map((w) => `${w.kind}:${w.value}`))})`),
      () => tx.execute<{ id: string; e: string }>(sql`SELECT id, lower(btrim(email)) AS e FROM gtm.prospects WHERE lower(btrim(email)) = ANY(${textArray(wanted.filter((w) => w.kind === "email").map((w) => w.value))})`),
      () => tx.execute<{ id: string; linkedin: string }>(sql`
        SELECT id, linkedin FROM gtm.prospects
        WHERE linkedin IS NOT NULL AND lower(linkedin) LIKE ANY(${textArray(wanted.filter((w) => w.kind === "li").map((w) => `%linkedin.com/in/${w.value.replace(/[\\%_]/g, (c) => `\\${c}`)}%`))})`),
    ]);
    const aliasOwner = new Map(taken.rows.map((r) => [`${r.kind}:${r.value}`, r.prospect_id]));
    const liveOwners = new Map<string, string[]>();
    for (const r of liveEmail.rows) liveOwners.set(`email:${r.e}`, [...(liveOwners.get(`email:${r.e}`) ?? []), r.id]);
    for (const r of liveLi.rows) {
      const k = `li:${liKey(r.linkedin)}`;
      liveOwners.set(k, [...(liveOwners.get(k) ?? []), r.id]);
    }
    const rows: { kind: string; value: string; prospect_id: string }[] = [];
    for (const w of wanted) {
      const k = `${w.kind}:${w.value}`;
      const other = [...(liveOwners.get(k) ?? []), aliasOwner.get(k)].find((x) => x !== undefined && x !== w.owner);
      if (other) reviews.push({ kind: "prospect", a: w.owner, b: other, reason: D16_ALIAS_TAKEN_WHY });
      else if (aliasOwner.get(k) !== w.owner && !rows.some((r) => r.kind === w.kind && r.value === w.value)) rows.push({ kind: w.kind, value: w.value, prospect_id: w.owner });
    }
    if (rows.length) {
      const res = await tx.execute(sql`
        INSERT INTO gtm.prospect_aliases (kind, value, prospect_id, created_at)
        SELECT u.kind, u.value, u.prospect_id, ${at} FROM jsonb_to_recordset(${jsonParam(rows)}) AS u(kind text, value text, prospect_id uuid)
        ON CONFLICT DO NOTHING`);
      counts.aliasesAdded += res.rowCount ?? 0;
    }
  }
  counts.aliasConflictReviews = await insertReviews(tx, reviews, at);

  // ---- 5. reviews, tags, events, rollup
  if (cs.reviews.create.length) {
    const rows = cs.reviews.create.map((r) => ({
      kind: r.entity,
      reason: r.reason,
      a: r.entity === "account" ? accountId(r.a) : prospectId(r.a),
      b: r.entity === "account" ? accountId(r.b) : prospectId(r.b),
      a_key: r.aKey,
      b_key: r.bKey,
      a_label: r.aLabel,
      b_label: r.bLabel,
    }));
    counts.reviewsCreated = await insertTypedReviews(tx, rows, at);
  }

  const eventRows: TimelineEventInput[] = [];
  if (cs.tags.ensure.length || cs.tags.add.length || cs.tags.remove.length) {
    const names = [...new Set([...cs.tags.ensure, ...cs.tags.add.map((t) => t.tagName), ...cs.tags.remove.map((t) => t.tagName)])];
    if (cs.tags.ensure.length) await tx.execute(sql`INSERT INTO gtm.campaign_tags (name) SELECT unnest(${textArray(cs.tags.ensure)}) ON CONFLICT (name) DO NOTHING`);
    const tags = await tx.execute<{ id: string; name: string }>(sql`SELECT id, name FROM gtm.campaign_tags WHERE name = ANY(${textArray(names)})`);
    const tagId = new Map(tags.rows.map((t) => [t.name, t.id]));
    const tagName = new Map(tags.rows.map((t) => [t.id, t.name]));
    for (const t of cs.tags.add) if (!tagId.has(t.tagName)) throw new Error("tag to add does not exist");
    const prospectAccount = await accountsOfProspects(tx, cs.tags.add.concat(cs.tags.remove).filter((t) => t.entity === "prospect").map((t) => prospectId(t.ref)));
    for (const entity of ["account", "prospect"] as const) {
      const table = sql.raw(entity === "account" ? "gtm.account_tags" : "gtm.prospect_tags");
      const col = sql.raw(entity === "account" ? "account_id" : "prospect_id");
      const ref = (r: string) => (entity === "account" ? accountId(r) : prospectId(r));
      const target = (rec: string) => (entity === "account" ? { accountId: rec } : { accountId: prospectAccount.get(rec)!, prospectId: rec });
      const add = cs.tags.add.filter((t) => t.entity === entity).map((t) => ({ r: ref(t.ref), t: tagId.get(t.tagName)! }));
      for (const part of chunked(add)) {
        const res = await tx.execute<{ r: string; t: string }>(sql`
          INSERT INTO ${table} (${col}, tag_id) SELECT DISTINCT u.r, u.t FROM jsonb_to_recordset(${jsonParam(part)}) AS u(r uuid, t uuid)
          ON CONFLICT DO NOTHING RETURNING ${col} AS r, tag_id AS t`);
        counts.tagsAdded += res.rows.length;
        for (const x of res.rows) eventRows.push(E.tagAdded(evCtx, target(x.r), { tagId: x.t, tagName: tagName.get(x.t)! }));
      }
      const rm = cs.tags.remove.filter((t) => t.entity === entity && tagId.has(t.tagName)).map((t) => ({ r: ref(t.ref), t: tagId.get(t.tagName)! }));
      for (const part of chunked(rm)) {
        const res = await tx.execute<{ r: string; t: string }>(sql`
          DELETE FROM ${table} l USING jsonb_to_recordset(${jsonParam(part)}) AS u(r uuid, t uuid)
          WHERE l.${col} = u.r AND l.tag_id = u.t RETURNING l.${col} AS r, l.tag_id AS t`);
        counts.tagsRemoved += res.rows.length;
        for (const x of res.rows) eventRows.push(E.tagRemoved(evCtx, target(x.r), { tagId: x.t, tagName: tagName.get(x.t)! }));
      }
    }
  }

  for (const e of cs.events) eventRows.push(eventRow(e, evCtx, accountId, prospectId));
  await insertEvents(tx, eventRows);
  counts.events = eventRows.length;

  // Accounts dropped by a merge no longer exist; their keep is already in `touched`.
  const live = [...touched].filter((id) => !accDrop.has(id));
  await recomputeRollup(tx, live);
  return { accountId, prospectId, touchedAccounts: new Set(live), counts };
}

function eventRow(e: ChangeSetEvent, ctx: EventContext, accountId: (r: string) => string, prospectId: (r: string) => string): TimelineEventInput {
  const target = { accountId: accountId(e.accountRef), prospectId: e.prospectRef ? prospectId(e.prospectRef) : null };
  return makeEvent(e.type, ctx, target, e.payload as never);
}

/** Inserts timeline rows in order; returns their ids in the same order. */
/**
 * Inserts timeline events in order. field_conflict events of one call share their
 * time, and the History column (M6 export) lists them by time: each one is put
 * k microseconds after the call's time (k = its position among them), so a
 * record's History lines keep the order they were written in (gate G5 C3).
 * A microsecond is below what a JS Date shows; at most a few hundred are used.
 */
export async function insertEvents(tx: Tx, rows: readonly TimelineEventInput[]): Promise<string[]> {
  const ids: string[] = [];
  let k = 0;
  const ordered = (e: TimelineEventInput) => (e.type === "field_conflict" ? { createdAt: sql`coalesce(${e.createdAt ?? null}::timestamptz, now()) + make_interval(secs => ${k++}::float8 / 1000000)` } : {});
  for (const part of chunked(rows, 500)) {
    const out = await tx.insert(schema.timelineEvents).values(
      part.map((e) => ({
        accountId: e.accountId,
        prospectId: e.prospectId,
        type: e.type,
        payload: e.payload,
        sourceLabel: e.sourceLabel,
        importBatchId: e.importBatchId,
        actor: e.actor,
        contentHash: e.contentHash ?? null,
        ...(e.createdAt ? { createdAt: e.createdAt } : {}),
        ...ordered(e),
      })),
    ).returning({ id: schema.timelineEvents.id });
    ids.push(...out.map((r) => r.id));
  }
  return ids;
}

async function accountsOfProspects(tx: Tx, ids: readonly string[]): Promise<Map<string, string>> {
  if (!ids.length) return new Map();
  const r = await tx.execute<{ id: string; account_id: string }>(sql`SELECT id, account_id FROM gtm.prospects WHERE id = ANY(${uuidArray(ids)})`);
  return new Map(r.rows.map((x) => [x.id, x.account_id]));
}

// ---------------------------------------------------------------- reviews

type ReviewRow = { kind: "account" | "prospect"; a: string; b: string; reason: string };

/** Reviews of alias conflicts: keys and labels are read from the records now (PY-style labels). */
async function insertReviews(tx: Tx, rows: readonly ReviewRow[], at: Date): Promise<number> {
  const uniq = rows.filter((r, i) => r.a !== r.b && rows.findIndex((x) => x.kind === r.kind && [x.a, x.b].sort().join() === [r.a, r.b].sort().join()) === i);
  if (!uniq.length) return 0;
  const accIds = uniq.filter((r) => r.kind === "account").flatMap((r) => [r.a, r.b]);
  const proIds = uniq.filter((r) => r.kind === "prospect").flatMap((r) => [r.a, r.b]);
  const [accs, pros] = await inSequence([
    () => accIds.length
      ? tx.execute<{ id: string; k: string; label: string }>(sql`
          SELECT id, account_key AS k, concat_ws(' · ', coalesce(company, 'None'), coalesce(nullif(country, ''), '?'), coalesce(nullif(website, ''), 'no web'), status) AS label
          FROM gtm.accounts WHERE id = ANY(${uuidArray(accIds)})`)
      : Promise.resolve({ rows: [] as { id: string; k: string; label: string }[] }),
    () => proIds.length
      ? tx.execute<{ id: string; k: string; label: string }>(sql`
          SELECT p.id, p.prospect_key AS k, concat_ws(' · ', coalesce(p.full_name, 'None'), coalesce(a.company, 'None'), coalesce(nullif(p.linkedin, ''), nullif(p.email, ''), '-')) AS label
          FROM gtm.prospects p JOIN gtm.accounts a ON a.id = p.account_id WHERE p.id = ANY(${uuidArray(proIds)})`)
      : Promise.resolve({ rows: [] as { id: string; k: string; label: string }[] }),
  ]);
  const info = new Map([...accs.rows, ...pros.rows].map((r) => [r.id, r]));
  return insertTypedReviews(
    tx,
    uniq.map((r) => ({ kind: r.kind, reason: r.reason, a: r.a, b: r.b, a_key: info.get(r.a)!.k, b_key: info.get(r.b)!.k, a_label: pySlice(info.get(r.a)!.label, 0, 1000), b_label: pySlice(info.get(r.b)!.label, 0, 1000) })),
    at,
  );
}

type TypedReview = { kind: "account" | "prospect"; reason: string; a: string; b: string; a_key: string; b_key: string; a_label: string; b_label: string };

async function insertTypedReviews(tx: Tx, rows: readonly TypedReview[], at: Date): Promise<number> {
  let n = 0;
  for (const part of chunked(rows.filter((r) => r.a !== r.b))) {
    const res = await tx.execute(sql`
      INSERT INTO gtm.merge_reviews (kind, reason, decision, detected_at, a_account_id, b_account_id, a_prospect_id, b_prospect_id, a_key, b_key, a_label, b_label)
      SELECT u.kind, u.reason, 'pending', ${at},
        CASE WHEN u.kind = 'account' THEN u.a END, CASE WHEN u.kind = 'account' THEN u.b END,
        CASE WHEN u.kind = 'prospect' THEN u.a END, CASE WHEN u.kind = 'prospect' THEN u.b END,
        u.a_key, u.b_key, u.a_label, u.b_label
      FROM jsonb_to_recordset(${jsonParam(part)}) AS u(kind text, reason text, a uuid, b uuid, a_key text, b_key text, a_label text, b_label text)
      ON CONFLICT DO NOTHING`);
    n += res.rowCount ?? 0;
  }
  return n;
}

// ---------------------------------------------------------------- merges

/**
 * Moves everything of each dropped record to its keep and deletes the dropped
 * records (changeset.ts header). `pairs`: drop → final keep (chains resolved).
 */
async function mergeRecords(tx: Tx, entity: "account" | "prospect", pairs: readonly { drop: string; keep: string }[], at: Date): Promise<void> {
  // `drop` is a reserved word: the JSON rows use f (from, dropped) and k (kept).
  const map = jsonParam(pairs.map((p) => ({ f: p.drop, k: p.keep })));
  const drops = pairs.map((p) => p.drop);
  const A = entity === "account";
  const aCol = sql.raw(A ? "a_account_id" : "a_prospect_id");
  const bCol = sql.raw(A ? "b_account_id" : "b_prospect_id");

  // Pending reviews of a dropped record are closed.
  await tx.execute(sql`
    UPDATE gtm.merge_reviews SET decision = 'superseded', decided_at = ${at}
    WHERE decision = 'pending' AND kind = ${entity} AND (${aCol} = ANY(${uuidArray(drops)}) OR ${bCol} = ANY(${uuidArray(drops)}))`);
  // "No" decisions move to the keep, one by one (few rows): self pairs and pairs the keep has stay on the dropped record.
  const noRows = await tx.execute<{ id: string; a: string; b: string }>(sql`
    SELECT id, ${aCol} AS a, ${bCol} AS b FROM gtm.merge_reviews
    WHERE decision = 'no' AND kind = ${entity} AND ${aCol} IS NOT NULL AND ${bCol} IS NOT NULL
      AND (${aCol} = ANY(${uuidArray(drops)}) OR ${bCol} = ANY(${uuidArray(drops)}))`);
  const keepOf = new Map(pairs.map((p) => [p.drop, p.keep]));
  for (const r of noRows.rows) {
    const a = keepOf.get(r.a) ?? r.a;
    const b = keepOf.get(r.b) ?? r.b;
    if (a === b) continue;
    const clash = await tx.execute(sql`
      SELECT 1 FROM gtm.merge_reviews WHERE id <> ${r.id} AND kind = ${entity} AND decision IN ('pending', 'no')
        AND least(${aCol}, ${bCol}) = least(${a}::uuid, ${b}::uuid) AND greatest(${aCol}, ${bCol}) = greatest(${a}::uuid, ${b}::uuid)`);
    if (clash.rowCount) continue;
    await tx.execute(sql`UPDATE gtm.merge_reviews SET ${aCol} = ${a}, ${bCol} = ${b} WHERE id = ${r.id}`);
  }

  await preserveExcelTagEntry(tx, entity, pairs);

  if (A) {
    await tx.execute(sql`UPDATE gtm.account_aliases t SET account_id = m.k FROM jsonb_to_recordset(${map}) AS m(f uuid, k uuid) WHERE t.account_id = m.f`);
    await tx.execute(sql`UPDATE gtm.prospects t SET account_id = m.k, updated_at = now() FROM jsonb_to_recordset(${map}) AS m(f uuid, k uuid) WHERE t.account_id = m.f`);
    await tx.execute(sql`UPDATE gtm.deals t SET account_id = m.k FROM jsonb_to_recordset(${map}) AS m(f uuid, k uuid) WHERE t.account_id = m.f`);
    await tx.execute(sql`
      INSERT INTO gtm.account_tags (account_id, tag_id)
      SELECT m.k, t.tag_id FROM gtm.account_tags t JOIN jsonb_to_recordset(${map}) AS m(f uuid, k uuid) ON t.account_id = m.f
      ON CONFLICT DO NOTHING`);
    await tx.execute(sql`UPDATE gtm.timeline_events t SET account_id = m.k FROM jsonb_to_recordset(${map}) AS m(f uuid, k uuid) WHERE t.account_id = m.f`);
    await tx.execute(sql`
      UPDATE gtm.accounts t SET locked_fields = ARRAY(SELECT DISTINCT x FROM unnest(t.locked_fields || d.locked_fields) AS x ORDER BY x)
      FROM jsonb_to_recordset(${map}) AS m(f uuid, k uuid) JOIN gtm.accounts d ON d.id = m.f
      WHERE t.id = m.k AND NOT (d.locked_fields <@ t.locked_fields)`);
  } else {
    await tx.execute(sql`UPDATE gtm.prospect_aliases t SET prospect_id = m.k FROM jsonb_to_recordset(${map}) AS m(f uuid, k uuid) WHERE t.prospect_id = m.f`);
    await tx.execute(sql`
      INSERT INTO gtm.prospect_tags (prospect_id, tag_id)
      SELECT m.k, t.tag_id FROM gtm.prospect_tags t JOIN jsonb_to_recordset(${map}) AS m(f uuid, k uuid) ON t.prospect_id = m.f
      ON CONFLICT DO NOTHING`);
    await tx.execute(sql`
      UPDATE gtm.timeline_events t SET prospect_id = m.k, account_id = k.account_id
      FROM jsonb_to_recordset(${map}) AS m(f uuid, k uuid) JOIN gtm.prospects k ON k.id = m.k
      WHERE t.prospect_id = m.f`);
    await tx.execute(sql`
      UPDATE gtm.prospects t SET locked_fields = ARRAY(SELECT DISTINCT x FROM unnest(t.locked_fields || d.locked_fields) AS x ORDER BY x)
      FROM jsonb_to_recordset(${map}) AS m(f uuid, k uuid) JOIN gtm.prospects d ON d.id = m.f
      WHERE t.id = m.k AND NOT (d.locked_fields <@ t.locked_fields)`);
  }
  await supersedeDuplicateResearch(tx, entity, [...new Set(pairs.map((p) => p.keep))]);
  if (A) await tx.execute(sql`DELETE FROM gtm.accounts WHERE id = ANY(${uuidArray(drops)})`);
  else await tx.execute(sql`DELETE FROM gtm.prospects WHERE id = ANY(${uuidArray(drops)})`);
}

/**
 * D15 after a merge: research entries of the same (account, prospect, content
 * hash) on a kept record — the newer ones point at the oldest (`superseded_by`)
 * and are hidden; their research_sources move to it (existing source: dropped).
 */
async function supersedeDuplicateResearch(tx: Tx, entity: "account" | "prospect", keeps: readonly string[]): Promise<void> {
  const scope = entity === "account" ? sql`e.account_id = ANY(${uuidArray(keeps)})` : sql`e.prospect_id = ANY(${uuidArray(keeps)})`;
  const dup = await tx.execute<{ id: string; oldest: string }>(sql`
    SELECT id, oldest FROM (
      SELECT e.id, first_value(e.id) OVER w AS oldest, row_number() OVER w AS n
      FROM gtm.timeline_events e
      WHERE e.type = 'research' AND e.superseded_by IS NULL AND e.deleted_at IS NULL AND ${scope}
      WINDOW w AS (PARTITION BY e.account_id, e.prospect_id, e.content_hash ORDER BY e.created_at, e.id)
    ) x WHERE n > 1`);
  if (!dup.rows.length) return;
  const map = jsonParam(dup.rows);
  await tx.execute(sql`
    INSERT INTO gtm.research_sources (event_id, source_label, import_batch_id, observed_at)
    SELECT m.oldest, s.source_label, s.import_batch_id, s.observed_at
    FROM gtm.research_sources s JOIN jsonb_to_recordset(${map}) AS m(id uuid, oldest uuid) ON s.event_id = m.id
    ON CONFLICT DO NOTHING`);
  await tx.execute(sql`DELETE FROM gtm.research_sources s USING jsonb_to_recordset(${map}) AS m(id uuid, oldest uuid) WHERE s.event_id = m.id`);
  await tx.execute(sql`UPDATE gtm.timeline_events t SET superseded_by = m.oldest FROM jsonb_to_recordset(${map}) AS m(id uuid, oldest uuid) WHERE t.id = m.id`);
}

/**
 * campaign-sql.ts (G3 note): a link whose first tag event is missing or a
 * tag_removed came from Excel and enters the campaign at start_date. When one
 * side of a merge has the tag from Excel and the other has a tag_added, the
 * moved events would make that tag_added the merged link's first event; a
 * tag_added by `migration` at the migration time keeps the Excel entry.
 */
async function preserveExcelTagEntry(tx: Tx, entity: "account" | "prospect", pairs: readonly { drop: string; keep: string }[]): Promise<void> {
  const ids = [...new Set(pairs.flatMap((p) => [p.drop, p.keep]))];
  const linkTable = sql.raw(entity === "account" ? "gtm.account_tags" : "gtm.prospect_tags");
  const linkCol = sql.raw(entity === "account" ? "account_id" : "prospect_id");
  const eventScope = entity === "account" ? sql`e.prospect_id IS NULL AND e.account_id` : sql`e.prospect_id`;
  const [links, firsts, migrated, owners] = await inSequence([
    () => tx.execute<{ rec: string; tag_id: string; name: string }>(sql`
      SELECT l.${linkCol} AS rec, l.tag_id, t.name FROM ${linkTable} l JOIN gtm.campaign_tags t ON t.id = l.tag_id WHERE l.${linkCol} = ANY(${uuidArray(ids)})`),
    () => tx.execute<{ rec: string; tag_id: string; type: string; name: string }>(sql`
      SELECT DISTINCT ON (rec, tag_id) rec, tag_id, type, name FROM (
        SELECT ${entity === "account" ? sql`e.account_id` : sql`e.prospect_id`} AS rec, e.payload->>'tagId' AS tag_id, e.payload->>'tagName' AS name, e.type, e.created_at, e.id
        FROM gtm.timeline_events e WHERE e.type IN ('tag_added', 'tag_removed') AND ${eventScope} = ANY(${uuidArray(ids)})
      ) x ORDER BY rec, tag_id, created_at, id`),
    () => tx.execute<{ rec: string; at: string }>(sql`
      SELECT ${entity === "account" ? sql`e.account_id` : sql`e.prospect_id`} AS rec, min(e.created_at) AS at
      FROM gtm.timeline_events e WHERE e.actor = 'migration' AND ${eventScope} = ANY(${uuidArray(ids)}) GROUP BY 1`),
    () => entity === "prospect" ? accountsOfProspects(tx, ids) : Promise.resolve(new Map<string, string>()),
  ]);
  const linked = new Map<string, string>();
  for (const l of links.rows) linked.set(`${l.rec}|${l.tag_id}`, l.name);
  const first = new Map(firsts.rows.map((f) => [`${f.rec}|${f.tag_id}`, f]));
  const migratedAt = new Map(migrated.rows.map((m) => [m.rec, new Date(m.at)]));
  const tags = new Map<string, string>();
  for (const l of links.rows) tags.set(l.tag_id, l.name);
  for (const f of firsts.rows) if (f.name) tags.set(f.tag_id, f.name);
  const out: TimelineEventInput[] = [];
  for (const { drop, keep } of pairs) {
    for (const [tagId, name] of tags) {
      const excel = (rec: string) => linked.has(`${rec}|${tagId}`) && first.get(`${rec}|${tagId}`)?.type !== "tag_added";
      const added = (rec: string) => first.get(`${rec}|${tagId}`)?.type === "tag_added";
      const excelSide = excel(keep) && added(drop) ? keep : excel(drop) && added(keep) ? drop : null;
      if (!excelSide) continue;
      const when = migratedAt.get(excelSide);
      if (!when) continue;
      const target = entity === "account" ? { accountId: keep } : { accountId: owners.get(keep)!, prospectId: keep };
      out.push(E.tagAdded({ actor: "migration" as ActorString, sourceLabel: sourceLabels.migration, importBatchId: null, at: when }, target, { tagId, tagName: name }));
      first.set(`${keep}|${tagId}`, { rec: keep, tag_id: tagId, type: "tag_added", name });
    }
  }
  await insertEvents(tx, out);
}
