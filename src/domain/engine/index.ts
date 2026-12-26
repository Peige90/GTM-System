// MergeEngine API (PLAN M3a): the port of gtm_merge.py (PY) 472-956 on an
// in-memory Snapshot (db.ts: DB class; ingest.ts: ingest_file; emit.ts:
// ChangeSet). The engine is pure: it reads a Snapshot and returns a ChangeSet;
// it never touches the database, files or the network. It takes rows, not files
// (the MCP tool upsert_accounts_prospects calls ingestRecords directly).
// Signatures were fixed at G0b; `ingestTables` and `runEngine` are additions:
// a research file can have several sheets and repeated or numeric-looking
// headers, which the header-keyed RawRow of `ingestRecords` cannot carry.
import type { ChangeSet } from "../changeset";
import { DomainError } from "../errors";
import { accountKey, liKey, prospectKey } from "../keys";
import { s } from "../normalize";
import { rollup } from "../rollup";
import type { Snapshot } from "../snapshot";
import type { Clock } from "../time";
import { STATUS_RANK, type Status } from "../vocab";
import { ACCOUNT_FIELD_OF, MERGE_EDIT_WHY, MERGE_REVIEW_WHY, MergeDb, PROSPECT_FIELD_OF, type WAccount, type WProspect } from "./db";
import { capturePreFinalize, emitChangeSet } from "./emit";
import { type EngineTable, type RowOutcome, ingestTables as ingestIntoDb } from "./ingest";

export { pyInboxLabel, type EngineTable } from "./ingest";
export { APP_EXPORT_SHEETS, ingestAppExport, isAppExport, type AppExportContext } from "./app-export";

/** One input row: header -> cell text, as read by reader.ts (port of read_table_rows, PY 347-373). */
export type RawRow = Readonly<Record<string, string>>;

/** Column index (header) -> canonical field of PY ALIASES (266-299), or `ignore`. */
export type ColumnMapping = Readonly<Record<string, string>>;

export type EngineContext = {
  snapshot: Snapshot;
  /** Source label written to Sources and notes (PY label, 891). */
  sourceLabel: string;
  clock: Clock;
  /** APP_TIMEZONE, for "today" in notes and review dates. */
  timeZone: string;
  /**
   * `standard`: PY ingest_file rules. `app-export`: a file the app exported (D9),
   * which goes through its own function, `ingestAppExport`; the ingest_file entry
   * points refuse it.
   */
  mode: "standard" | "app-export";
};

export type EngineRun = {
  changeSet: ChangeSet;
  /** Working state after finalize (parity harness, tests). */
  db: MergeDb;
  rows: RowOutcome[];
  /** finalize duration in ms (build plan G2: finalize is measured). */
  finalizeMs: number;
};

export type EngineInput = {
  snapshot: Snapshot;
  sourceLabel: string;
  tables?: readonly EngineTable[];
  /** Review "Yes" merges applied before the rows (PY apply_review_answers, 689). */
  merges?: readonly { entity: "account" | "prospect"; keepId: string; dropId: string; reviewId: string | null }[];
  /** D5 oracle: keep every similar_accounts candidate list. */
  keepCandidates?: boolean;
  /** Oracle only: similar_accounts over every account, by id, before the rows (PY scan_existing, 858, without its cap). */
  similarAll?: boolean;
  /** Parity only: no D18 / D19 (src/domain/engine/db.ts DbOptions). */
  pyCompat?: boolean;
};

/** Merges, rows, finalize, ChangeSet. */
export function runEngine(input: EngineInput): EngineRun {
  const db = new MergeDb(input.snapshot, { keepCandidates: input.keepCandidates, pyCompat: input.pyCompat });
  for (const m of input.merges ?? []) applyMerge(db, m.entity, m.keepId, m.dropId, m.reviewId);
  if (input.similarAll) for (const id of [...db.accounts.keys()].sort((x, y) => x - y)) db.similarAccountsAll(id);
  const rows = input.tables ? ingestIntoDb(db, input.tables, input.sourceLabel) : [];
  const pre = capturePreFinalize(db);
  const t0 = performance.now();
  const [merged, pmerged] = db.finalize();
  const finalizeMs = performance.now() - t0;
  return { changeSet: emitChangeSet({ db, rows, merged, pmerged, pre }), db, rows, finalizeMs };
}

function applyMerge(db: MergeDb, entity: "account" | "prospect", keepId: string, dropId: string, reviewId: string | null): void {
  if (keepId === dropId) throw new DomainError("VALIDATION", "A record cannot be merged into itself.", { entity });
  if (entity === "account") {
    const keep = findAccount(db, keepId);
    const drop = findAccount(db, dropId);
    db.mergeAccounts(keep.id, drop.id, MERGE_REVIEW_WHY, "review", reviewId);
  } else {
    db.mergeProspects(findProspect(db, keepId), findProspect(db, dropId), MERGE_REVIEW_WHY, "review", reviewId);
  }
}

function findAccount(db: MergeDb, ref: string): WAccount {
  for (const a of db.accounts.values()) if (a.ref === ref) return a;
  throw new DomainError("NOT_FOUND", "Account not found in the snapshot.", { entity: "account" });
}

function findProspect(db: MergeDb, ref: string): WProspect {
  const p = db.prospects.find((x) => x.ref === ref);
  if (!p) throw new DomainError("NOT_FOUND", "Prospect not found in the snapshot.", { entity: "prospect" });
  return p;
}

function requireStandard(ctx: EngineContext): void {
  // D9 (identity mapping of an app export) is not a PY rule: ingestAppExport, never ingest_file.
  if (ctx.mode !== "standard") throw new DomainError("VALIDATION", "An app export is imported with ingestAppExport (D9).", { mode: ctx.mode });
}

/** Port of ingest_file (PY 877-954) over the tables of one file, followed by finalize. */
export function ingestTables(tables: readonly EngineTable[], ctx: EngineContext): ChangeSet {
  requireStandard(ctx);
  return runEngine({ snapshot: ctx.snapshot, sourceLabel: ctx.sourceLabel, tables }).changeSet;
}

/**
 * Port of ingest_file (PY 877-954) followed by finalize, for one table given as
 * header-keyed rows. Header order is the order of first appearance; a header
 * maps to the field `mapping[header]` (`ignore` or absent = unmapped).
 */
export function ingestRecords(rows: readonly RawRow[], mapping: ColumnMapping, ctx: EngineContext): ChangeSet {
  const headers: string[] = [];
  for (const r of rows) for (const h of Object.keys(r)) if (!headers.includes(h)) headers.push(h);
  const m = new Map<number, string>();
  headers.forEach((h, i) => {
    const f = mapping[h];
    if (f && f !== "ignore") m.set(i, f);
  });
  const body = rows.map((r) => headers.map((h) => r[h] ?? null));
  return ingestTables([{ sheet: "", headers, mapping: m, body }], ctx);
}

/** Port of finalize (PY 776-856) on the snapshot as is (migration fixed point, M2.6e). */
export function finalize(ctx: EngineContext): ChangeSet {
  return runEngine({ snapshot: ctx.snapshot, sourceLabel: ctx.sourceLabel }).changeSet;
}

/** Review "Yes" (PY merge_accounts 714 / merge_prospects 753, then finalize). */
export function mergeRecords(entity: "account" | "prospect", keepId: string, dropId: string, reviewId: string | null, ctx: EngineContext): ChangeSet {
  return runEngine({ snapshot: ctx.snapshot, sourceLabel: ctx.sourceLabel, merges: [{ entity, keepId, dropId, reviewId }] }).changeSet;
}

/**
 * D13 result of step 1 when the edit would collide with another record's key.
 * `prospects`: prospect key collisions the edit causes (an account key change
 * re-keys its name-keyed prospects; a merge of accounts brings prospects together):
 * `id` would be merged into `withId` (the one already holding the key). They are
 * never merged silently: step 2 lists them in `confirmProspectMerges`.
 */
export type KeyCollision = {
  kind: "key_collision";
  withId: string;
  withLabel: string;
  dataVersion: number;
  prospects: { id: string; withId: string }[];
};

/**
 * updateFields step 1 / step 2 (D13): applies an intentional patch (locks the
 * fields), marks an edited account as touched (D2 recomputes its Segment and
 * Region unless locked) and runs finalize. A collision with another record's key
 * — or a prospect key collision the edit causes — returns KeyCollision and nothing
 * else, unless step 2 confirms it: `confirmMergeWith` (the record the edited one
 * collides with; the edited record is merged into it and the patch re-applied to
 * the kept record) and `confirmProspectMerges` (ids of the prospects to merge away).
 */
export function editFields(
  entity: "account" | "prospect",
  id: string,
  patch: Readonly<Record<string, string | null>>,
  opts: { confirmMergeWith?: string; confirmProspectMerges?: readonly string[] },
  ctx: EngineContext,
): ChangeSet | KeyCollision {
  const db = new MergeDb(ctx.snapshot);
  const colOf = new Map([...(entity === "account" ? ACCOUNT_FIELD_OF : PROSPECT_FIELD_OF)].map(([col, fid]) => [fid, col]));
  const apply = (rec: WAccount | WProspect) => {
    for (const [fid, value] of Object.entries(patch)) {
      const col = colOf.get(fid);
      if (fid === "next_action_due") rec.app.next_action_due = value;
      else if (!col || fid === "sources" || fid === "data_flags") throw new DomainError("VALIDATION", "Field cannot be edited.", { field: fid });
      else if (entity === "account" && fid === "own_status") {
        if (value === null || !(value in STATUS_RANK)) throw new DomainError("VALIDATION", "Status must be a known status.", { field: fid });
        (rec as WAccount).own = value as Status;
        rec.f.Status = value;
      } else rec.f[col] = value;
      rec.locked.add(fid);
    }
    if (entity === "account") db.touched.add((rec as WAccount).id);
  };
  const proKey = (p: WProspect) => prospectKey(p.f, accountKey(db.acc(p.acc).f));
  const collision = (rec: WAccount | WProspect): WAccount | WProspect | null => {
    if (entity === "account") {
      const k = accountKey(rec.f);
      for (const a of db.accounts.values()) if (a !== rec && accountKey(a.f) === k) return a;
      return null;
    }
    const k = proKey(rec as WProspect);
    return db.prospects.find((x) => x !== rec && proKey(x) === k) ?? null;
  };
  const target = entity === "account" ? findAccount(db, id) : findProspect(db, id);
  apply(target);
  const other = collision(target);
  let keptRef = target.ref;
  if (other) {
    // In memory only: the merge shows which prospects the edit brings together.
    if (entity === "account") db.mergeAccounts((other as WAccount).id, (target as WAccount).id, MERGE_EDIT_WHY, "edit_collision");
    else db.mergeProspects(other as WProspect, target as WProspect, MERGE_EDIT_WHY, "edit_collision");
    apply(other);
    keptRef = other.ref;
  }
  // Cascaded prospect collisions (the snapshot has none: every one comes from this edit).
  const pairs: [WProspect, WProspect][] = [];
  if (entity === "account") {
    const byKey = new Map<string, WProspect[]>();
    for (const p of db.prospects) byKey.set(proKey(p), [...(byKey.get(proKey(p)) ?? []), p]);
    for (const [k, group] of byKey) {
      if (group.length < 2) continue;
      const keep = group.find((p) => p.oldKey === k) ?? group[0]!;
      for (const p of group) if (p !== keep) pairs.push([keep, p]);
    }
  }
  const confirmed = new Set(opts.confirmProspectMerges ?? []);
  const unconfirmedProspects = pairs.some(([, drop]) => !confirmed.has(drop.ref));
  if ((other && opts.confirmMergeWith !== other.ref) || unconfirmedProspects) {
    const first = other ?? pairs[0]![0];
    const label = "Company" in first.f && entity === "account" && other ? (first.f.Company ?? "") : (first.f["Full name"] ?? "");
    return { kind: "key_collision", withId: first.ref, withLabel: label, dataVersion: ctx.snapshot.dataVersion, prospects: pairs.map(([keep, drop]) => ({ id: drop.ref, withId: keep.ref })) };
  }
  for (const [keep, drop] of pairs) db.mergeProspects(keep, drop, MERGE_EDIT_WHY, "edit_collision");
  const pre = capturePreFinalize(db);
  const [merged, pmerged] = db.finalize();
  return emitChangeSet({ db, rows: [], merged, pmerged, pre, edited: { ref: keptRef, fields: new Set(Object.keys(patch)) } });
}

export type InvariantReport = {
  ok: boolean;
  /** Counts only; never keys or values (logged and shown in migrate output). */
  counts: Record<string, number>;
};

/**
 * Engine invariants used by migrate-excel step (d) and scripts/check-invariants.ts.
 * Fails on duplicate keys, orphan prospects, aliases that collide with another
 * record's live value and a stored rollup (status, last touch) that differs from
 * rollup(); stale stored keys are counted, not failed (M2.6d).
 */
export function checkInvariants(snapshot: Snapshot): InvariantReport {
  const accountIds = new Set(snapshot.accounts.map((a) => a.id));
  const orphanProspects = snapshot.prospects.filter((p) => !accountIds.has(p.accountId)).length;
  const counts: Record<string, number> = { accounts: snapshot.accounts.length, prospects: snapshot.prospects.length, orphanProspects };
  if (orphanProspects) return { ok: false, counts };
  const db = new MergeDb(snapshot);
  const dup = (keys: string[]) => keys.length - new Set(keys).size;
  const accKeys = snapshot.accounts.map((a) => a.key);
  const proKeys = snapshot.prospects.map((p) => p.key);
  counts.duplicateAccountKeys = dup(accKeys);
  counts.duplicateProspectKeys = dup(proKeys);
  counts.staleAccountKeys = [...db.accounts.values()].filter((a) => accountKey(a.f) !== a.oldKey).length;
  counts.staleProspectKeys = db.prospects.filter((p) => prospectKey(p.f, db.acc(p.acc).oldKey) !== p.oldKey).length;
  const ownerOfKey = new Map(snapshot.accounts.map((a) => [a.key, a.id]));
  counts.aliasOnLiveKey = snapshot.accountAliases.filter((al) => ownerOfKey.has(al.aliasKey) && ownerOfKey.get(al.aliasKey) !== al.accountId).length;
  const liveLi = new Map<string, string>();
  const liveEmail = new Map<string, string>();
  for (const p of db.prospects) {
    const li = liKey(p.f.LinkedIn);
    if (li) liveLi.set(li, p.ref);
    const e = s(p.f.Email).toLowerCase();
    if (e.includes("@")) liveEmail.set(e, p.ref);
  }
  counts.prospectAliasOnLiveValue = snapshot.prospectAliases.filter((al) => {
    const owner = (al.kind === "li" ? liveLi : liveEmail).get(al.value);
    return owner !== undefined && owner !== al.prospectId;
  }).length;
  // Rollup invariant (SPEC §4.1): stored status / last touch = rollup(own, prospects).
  const prospectsOf = new Map<string, { id: string; status: Status; lastTouch: string | null }[]>();
  for (const p of snapshot.prospects) prospectsOf.set(p.accountId, [...(prospectsOf.get(p.accountId) ?? []), { id: p.id, status: p.status, lastTouch: p.fields.last_touch ?? null }]);
  counts.rollupStatusMismatch = 0;
  counts.rollupLastTouchMismatch = 0;
  for (const a of snapshot.accounts) {
    const r = rollup({ ownStatus: a.ownStatus, ownLastTouch: a.fields.own_last_touch ?? null, prospects: prospectsOf.get(a.id) ?? [] });
    if (r.status !== a.status) counts.rollupStatusMismatch++;
    if ((r.lastTouch ?? null) !== (a.lastTouch ?? null)) counts.rollupLastTouchMismatch++;
  }
  const ok =
    counts.duplicateAccountKeys + counts.duplicateProspectKeys + counts.aliasOnLiveKey + counts.prospectAliasOnLiveValue + counts.rollupStatusMismatch + counts.rollupLastTouchMismatch === 0;
  return { ok, counts };
}
