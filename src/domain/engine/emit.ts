// ChangeSet of an engine run: the difference between the Snapshot the run
// started from and the working state after finalize (PLAN M3a). Records created
// and then merged away in the same run never appear (their rows, prospects and
// conflicts point at the record kept). What applyChangeSet derives from
// `merges[]` (src/domain/changeset.ts header) is not repeated here. Every new
// alias is emitted in `aliases` (PY's account_key(B) at merge time and B's Key
// phụ unless equal to key(A), PY 743-745; B's differing LinkedIn/email, D16);
// applyChangeSet only re-points the alias rows B already had.
// Events: `created` per new record; per changed field of an existing record one
// `status_changed` / `outcome_changed` / `field_changed` (initial → final); one
// `field_conflict` per D1 conflict; one `merged` per merge of an existing record.
// A field_changed `reason` is `import` when the value had changed before
// finalize, else `merge` when the record kept a merge, else `derived`.
import { CHANGESET_VERSION, type ChangeSet, changeSetEvents as E } from "../changeset";
import { pySlice } from "../normalize";
import { OUTCOMES, type Outcome, type Status } from "../vocab";
import { ACCOUNT_FIELD_OF, KEY_ALIAS_COL, type MergeDb, PROSPECT_FIELD_OF, type V, type WAccount, type WProspect, splitList } from "./db";
import type { RowOutcome } from "./ingest";

type Value = string | null | string[];
type Values = Record<string, Value>;

const norm = (v: V | undefined): string | null => (v == null || v === "" ? null : v);
const same = (a: Value | undefined, b: Value | undefined): boolean => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** App field values of a working account (field id → value). */
export function accountValues(a: WAccount): Values {
  const out: Values = {};
  for (const [col, fid] of ACCOUNT_FIELD_OF) {
    if (fid === "own_status") out[fid] = a.own;
    else if (fid === "sources") out[fid] = splitList(a.f.Sources);
    else if (fid === "data_flags") out[fid] = splitList(a.f["Data flag"]);
    else out[fid] = norm(a.f[col]);
  }
  out.next_action_due = norm(a.app.next_action_due);
  return out;
}

export function prospectValues(p: WProspect): Values {
  const out: Values = {};
  for (const [col, fid] of PROSPECT_FIELD_OF) {
    if (fid === "sources") out[fid] = splitList(p.f.Sources);
    else if (fid === "data_flags") out[fid] = splitList(p.f["Data flag"]);
    else out[fid] = norm(p.f[col]);
  }
  out.next_action_due = norm(p.app.next_action_due);
  return out;
}

/** Field values of every record before finalize, keyed by ref (for the field_changed reason). */
export type PreFinalize = Map<string, Values>;
export function capturePreFinalize(db: MergeDb): PreFinalize {
  const m: PreFinalize = new Map();
  for (const a of db.accounts.values()) m.set(a.ref, accountValues(a));
  for (const p of db.prospects) m.set(p.ref, prospectValues(p));
  return m;
}

export type EmitInput = {
  db: MergeDb;
  rows: readonly RowOutcome[];
  merged: number;
  pmerged: number;
  pre: PreFinalize;
  /** Fields set by an intentional edit (D13 editFields): reason `edit`, locked. */
  edited?: { ref: string; fields: ReadonlySet<string> };
  /** `account_aliases.reason` of the new aliases: `merge` (PY 743-745) or `import` (D9 Key phụ). */
  aliasReason?: string;
};

export function emitChangeSet({ db, rows, merged, pmerged, pre, edited, aliasReason = "merge" }: EmitInput): ChangeSet {
  const snap = db.snapshot;
  const snapAcc = new Map(snap.accounts.map((a) => [a.id, a]));
  const snapPro = new Map(snap.prospects.map((p) => [p.id, p]));

  // Merge chains: dropped → kept, by internal id / object.
  const accDrop = new Map<number, number>();
  const proDrop = new Map<WProspect, WProspect>();
  const refOfAcc = new Map<number, string>();
  for (const a of db.accounts.values()) refOfAcc.set(a.id, a.ref);
  const keptMerge = new Set<string>();
  for (const m of db.merges) {
    if (m.entity === "account") {
      accDrop.set(m.drop, m.keep);
      refOfAcc.set(m.drop, m.dropRef);
    } else proDrop.set(m.drop, m.keep);
  }
  const finalAcc = (id: number): WAccount => {
    let x = id;
    while (accDrop.has(x)) x = accDrop.get(x)!;
    return db.acc(x);
  };
  const finalPro = (p: WProspect): WProspect => {
    let x = p;
    while (proDrop.has(x)) x = proDrop.get(x)!;
    return x;
  };
  const idOfAccRef = new Map<string, number>();
  for (const [id, ref] of refOfAcc) idOfAccRef.set(ref, id);
  const proOfRef = new Map<string, WProspect>();
  for (const p of db.prospects) proOfRef.set(p.ref, p);
  for (const m of db.merges) if (m.entity === "prospect") proOfRef.set(m.dropRef, m.drop);
  const resolveAccRef = (ref: string) => (idOfAccRef.has(ref) ? finalAcc(idOfAccRef.get(ref)!).ref : ref);
  const resolveProRef = (ref: string) => (proOfRef.has(ref) ? finalPro(proOfRef.get(ref)!).ref : ref);
  for (const m of db.merges) keptMerge.add(m.entity === "account" ? finalAcc(m.keep).ref : finalPro(m.keep).ref);

  const cs: ChangeSet = {
    version: CHANGESET_VERSION,
    engine: "ts",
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
      rows: db.report.rows,
      accountsNew: db.report.accNew,
      accountsMatched: db.report.accMatch,
      prospectsNew: db.report.proNew,
      prospectsMatched: db.report.proMatch,
      reviews: db.report.review,
      skipped: db.report.skipped,
      mergedAccounts: merged,
      mergedProspects: pmerged,
    },
  };
  const ev = cs.events;

  const changeEvents = (accountRef: string, prospectRef: string | null, ref: string, before: Values, after: Values) => {
    const refs = { accountRef, prospectRef };
    const set: Values = {};
    for (const fid of Object.keys(after)) {
      if (same(before[fid], after[fid])) continue;
      set[fid] = after[fid]!;
      const isEdit = edited?.ref === ref && edited.fields.has(fid);
      const locked = isEdit;
      if (fid === "own_status" || (prospectRef !== null && fid === "status")) {
        ev.push(E.statusChanged(refs, { from: (before[fid] as Status | null) ?? null, to: after[fid] as Status, locked }));
      } else if (fid === "outcome" && isOutcome(before[fid]) && isOutcome(after[fid])) {
        ev.push(E.outcomeChanged(refs, { from: (before[fid] as Outcome | null) ?? null, to: (after[fid] as Outcome | null) ?? null, locked }));
      } else {
        const reason = isEdit ? "edit" : !same(before[fid], pre.get(ref)?.[fid]) ? "import" : keptMerge.has(ref) ? "merge" : "derived";
        ev.push(E.fieldChanged(refs, { field: fid, from: before[fid] ?? null, to: after[fid] ?? null, locked, reason }));
      }
    }
    return set;
  };

  // Accounts
  for (const a of db.accounts.values()) {
    const vals = accountValues(a);
    if (a.isNew) {
      const fields: Values = {};
      for (const [k, v] of Object.entries(vals)) if (v !== null && !(Array.isArray(v) && v.length === 0)) fields[k] = v;
      cs.accounts.create.push({ ref: a.ref, key: a.f["Account key"]!, seq: a.seq, fields, lockedFields: [...a.locked].sort() });
      ev.push(E.created({ accountRef: a.ref, prospectRef: null }, { status: a.own }));
      continue;
    }
    const s0 = snapAcc.get(a.ref)!;
    const before = initialValues(s0.fields as Record<string, V | undefined>, vals);
    before.own_status = s0.ownStatus;
    before.sources = [...s0.sources];
    before.data_flags = [...s0.dataFlags];
    const set = changeEvents(a.ref, null, a.ref, before, vals);
    const locked = [...a.locked].sort();
    const lockChanged = !same(locked, [...s0.lockedFields].sort());
    const keyChanged = a.f["Account key"] !== s0.key;
    if (Object.keys(set).length || lockChanged || keyChanged) {
      cs.accounts.update.push({ id: a.ref, ...(keyChanged ? { key: a.f["Account key"]! } : {}), set, ...(lockChanged ? { lockedFields: locked } : {}) });
    }
  }

  // Prospects
  for (const p of db.prospects) {
    const vals = prospectValues(p);
    const acc = finalAcc(p.acc);
    if (p.isNew) {
      const fields: Values = {};
      for (const [k, v] of Object.entries(vals)) if (v !== null && !(Array.isArray(v) && v.length === 0)) fields[k] = v;
      cs.prospects.create.push({ ref: p.ref, accountRef: acc.ref, key: p.f["Prospect key"]!, seq: p.seq, fields, lockedFields: [...p.locked].sort() });
      ev.push(E.created({ accountRef: acc.ref, prospectRef: p.ref }, { status: asStatusOrTarget(p.f.Status) }));
      continue;
    }
    const s0 = snapPro.get(p.ref)!;
    const before = initialValues(s0.fields as Record<string, V | undefined>, vals);
    before.status = s0.status;
    before.sources = [...s0.sources];
    before.data_flags = [...s0.dataFlags];
    vals.status = asStatusOrTarget(p.f.Status);
    const set = changeEvents(acc.ref, p.ref, p.ref, before, vals);
    const locked = [...p.locked].sort();
    const lockChanged = !same(locked, [...s0.lockedFields].sort());
    const keyChanged = p.f["Prospect key"] !== s0.key;
    const moved = acc.ref !== s0.accountId;
    if (Object.keys(set).length || lockChanged || keyChanged || moved) {
      cs.prospects.update.push({
        id: p.ref,
        ...(keyChanged ? { key: p.f["Prospect key"]! } : {}),
        ...(moved ? { accountRef: acc.ref } : {}),
        set,
        ...(lockChanged ? { lockedFields: locked } : {}),
      });
    }
  }

  // Merges of existing records (a new record merged away simply is not created).
  for (const m of db.merges) {
    if (m.dropIsNew) continue;
    const keepRef = m.entity === "account" ? (db.accounts.get(m.keep)?.ref ?? refOfAcc.get(m.keep)!) : m.keep.ref;
    cs.merges.push({ entity: m.entity, keep: keepRef, drop: m.dropRef, reason: m.reason, reviewId: m.reviewId });
    const payload = { droppedId: m.dropRef, droppedKey: m.dropOldKey || m.dropKeyAtMerge, droppedLabel: pySlice(m.dropLabel, 0, 1000), reason: m.reason, reviewId: m.reviewId };
    if (m.entity === "account") ev.push(E.merged({ accountRef: finalAcc(m.keep).ref, prospectRef: null }, payload));
    else {
      const kept = finalPro(m.keep);
      ev.push(E.merged({ accountRef: finalAcc(kept.acc).ref, prospectRef: kept.ref }, payload));
    }
  }
  // Every NEW alias is explicit: applyChangeSet only re-points the alias rows B already had (changeset.ts header).
  const existingAccountAliases = new Map<string, Set<string>>();
  for (const al of snap.accountAliases) {
    const owner = resolveAccRef(al.accountId);
    existingAccountAliases.set(owner, new Set([...(existingAccountAliases.get(owner) ?? []), al.aliasKey]));
  }
  for (const a of db.accounts.values()) {
    const skip = existingAccountAliases.get(a.ref) ?? new Set<string>();
    for (const al of splitList(a.f[KEY_ALIAS_COL])) if (!skip.has(al)) cs.aliases.account.push({ aliasKey: al, accountRef: a.ref, reason: aliasReason });
  }
  const existingProspectAliases = new Set(snap.prospectAliases.map((x) => `${x.kind}:${x.value}`));
  for (const p of db.prospects) {
    for (const al of db.prospectAliasesOf(p)) {
      if (!existingProspectAliases.has(`${al.kind}:${al.value}`)) cs.aliases.prospect.push({ kind: al.kind, value: al.value, prospectRef: p.ref });
    }
  }

  // Conflicts (D1), retargeted to the records kept.
  for (const c of db.conflictEvents) {
    if (c.entity === "account") {
      ev.push(E.fieldConflict({ accountRef: finalAcc(c.acc).ref, prospectRef: null }, c.c));
    } else {
      const p = finalPro(c.pro);
      ev.push(E.fieldConflict({ accountRef: finalAcc(p.acc).ref, prospectRef: p.ref }, c.c));
    }
  }

  // Reviews (PY 835-855; D8).
  for (const r of db.finalReviews(resolveAccRef, resolveProRef)) {
    if (r.kind === "Account") {
      const A = db.acc(r.a);
      const B = db.acc(r.b);
      cs.reviews.create.push({ entity: "account", a: A.ref, b: B.ref, reason: r.why, aKey: A.f["Account key"]!, bKey: B.f["Account key"]!, aLabel: pySlice(r.descA, 0, 1000), bLabel: pySlice(r.descB, 0, 1000) });
    } else {
      cs.reviews.create.push({ entity: "prospect", a: r.a.ref, b: r.b.ref, reason: r.why, aKey: r.a.f["Prospect key"]!, bKey: r.b.f["Prospect key"]!, aLabel: pySlice(r.descA, 0, 1000), bLabel: pySlice(r.descB, 0, 1000) });
    }
  }

  for (const r of rows) {
    if (r.skipped) cs.skippedRows.push({ row: r.row, reason: r.reason ?? "missing_company" });
    else cs.rowRefs.push({ row: r.row, accountRef: finalAcc(r.acc!).ref, prospectRef: r.pro ? finalPro(r.pro).ref : null });
  }
  return cs;
}

function initialValues(fields: Record<string, V | undefined>, keys: Values): Values {
  const out: Values = {};
  for (const fid of Object.keys(keys)) out[fid] = norm(fields[fid]);
  return out;
}

const isOutcome = (v: Value | undefined): boolean => v == null || (typeof v === "string" && (OUTCOMES as readonly string[]).includes(v));
const asStatusOrTarget = (v: V): Status => (v === "Outreach" || v === "Meeting" || v === "Qualified Lead" ? v : "Target");
