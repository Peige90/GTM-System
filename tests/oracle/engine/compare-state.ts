// P-2 state comparison: the TS engine's working state after finalize against
// the PY engine's dump, record by record and column by column, plus reviews,
// similar_accounts candidates, merges, row references and report counters.
// Deviations of PLAN §3.4 are proved by rule and counted, never waved through:
//   D1  a PY History line the TS engine did not record because the same record
//       already had a conflict with the same (field, incoming, source);
//   D5  the top-3 of similar_accounts differ only by candidate order (the full
//       candidate sets are equal and both picks come from them);
//   D8  a review pair kept by one side and dropped by the other only because PY
//       deduplicates by stored key text and the app by record id;
//   D16 a review only the app raises: a merged prospect's LinkedIn/email that is
//       another prospect's live value or alias (PY has no prospect aliases).
// A mismatch keeps the two values in memory for the signature printer; values
// are never printed (parity-engine.ts prints classes, counts, char classes).
import { ACCOUNT_COLS, D16_ALIAS_TAKEN_WHY, HISTORY_COL, KEY_ALIAS_COL, MergeDb, PROSPECT_COLS, TAGS_COL, type WAccount, type WProspect, pairKey, splitList } from "../../../src/domain/engine/db";
import type { ChangeSet } from "../../../src/domain/changeset";
import { todate } from "../../../src/domain/normalize";
import { parseHistoryLine } from "../../../src/domain/timeline";
import { STATUS_RANK, type Status } from "../../../src/domain/vocab";
import { type BuiltSnapshot, type Cols, type FinalRun, type InitialDump, pyText } from "./dump";

export type Mismatch = { cls: string; ordinal: number | null; isNew: boolean; py: string; ts: string };
export type StateResult = {
  mismatches: Mismatch[];
  deviations: { D1: number; D5: number; D8: number; D16: number };
  compared: { accounts: number; prospects: number; reviews: number; rows: number; candidateCalls: number; merges: number };
  /** Review pairs explained by D5 / D8 (canonical keys), reused by the ChangeSet comparison. */
  reviewDeviationKeys: Set<string>;
};

const LIST_COLS = new Set(["Sources", "Data flag", TAGS_COL, KEY_ALIAS_COL]);
const DATE_COLS = new Set(["First touch", "Last touch", "Meeting date"]);
const COPY_COLS = ["Account key", "Company", "Segment", "Country", "Industry", "Business line"];
const nz = (v: string | null | undefined) => (v == null ? "" : v);

export function slug(col: string): string {
  return (
    col
      .normalize("NFD")
      .replace(/\p{M}/gu, "")
      .replace(/đ/g, "d")
      .toLowerCase()
      .replace(/^#\s*/, "n_")
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_|_$/g, "")
      .slice(0, 40) || "col"
  );
}

/** Value equality by column (lists split, dates via todate, empty = null); also used by P-9 (recovery-p9.ts). */
export function sameValue(col: string, py: string | null, ts: string | null): boolean {
  if (LIST_COLS.has(col)) return splitList(py).join("\u0000") === splitList(ts).join("\u0000");
  if (DATE_COLS.has(col)) {
    const a = todate(py);
    const b = todate(ts);
    if (a || b) return a === b;
  }
  return nz(py) === nz(ts);
}

const histLine = (c: { field: string; current: string; incoming: string; source: string }) => `${c.field}: "${c.incoming}" (${c.source}) khác với "${c.current}"`;
const linesOf = (t: string | null) => new Set(nz(t).split("\n").filter((x) => x));

export function compareState(built: BuiltSnapshot, initial: InitialDump, py: FinalRun, db: MergeDb, cs: ChangeSet): StateResult {
  const mm: Mismatch[] = [];
  const dev = { D1: 0, D5: 0, D8: 0, D16: 0 };
  const reviewDeviationKeys = new Set<string>();
  const add = (cls: string, ordinal: number | null, isNew: boolean, pyv: string | null | number, tsv: string | null | number) =>
    mm.push({ cls, ordinal, isNew, py: String(pyv ?? ""), ts: String(tsv ?? "") });

  const maxId = Math.max(0, ...initial.accounts.map((a) => a.id));
  const nPro = initial.prospects.length;
  const accRefOf = (id: number) => built.accRef.get(id) ?? `tmp:acc:${id - maxId}`;
  const proRefOf = (pidx: number) => built.proRef.get(pidx) ?? `tmp:pro:${pidx - nPro + 1}`;
  const ordOfAcc = new Map(initial.accounts.map((a, i) => [a.id, i + 2]));
  const ordOfPro = new Map(initial.prospects.map((p, i) => [p.pidx, i + 2]));
  const initAcc = new Map(initial.accounts.map((a) => [a.id, a]));
  const initPro = new Map(initial.prospects.map((p) => [p.pidx, p]));

  // ---- merge chains (history lines of dropped records belong to the kept one)
  const dropsInto = new Map<string, string[]>();
  for (const m of py.merges) {
    const keep = m.entity === "account" ? `a${m.keep}` : `p${m.keep}`;
    dropsInto.set(keep, [...(dropsInto.get(keep) ?? []), m.entity === "account" ? `a${m.drop}` : `p${m.drop}`]);
  }
  const oldLines = (k: string, seen = new Set<string>()): Set<string> => {
    if (seen.has(k)) return new Set();
    seen.add(k);
    const id = Number(k.slice(1));
    const cols = k[0] === "a" ? initAcc.get(id)?.cols : initPro.get(id)?.cols;
    const out = linesOf(pyText(cols?.[HISTORY_COL]));
    for (const d of dropsInto.get(k) ?? []) for (const l of oldLines(d, seen)) out.add(l);
    return out;
  };

  // ---- TS records by ref; new conflicts by final record
  const tsAcc = new Map<string, WAccount>();
  for (const a of db.accounts.values()) tsAcc.set(a.ref, a);
  const tsPro = new Map<string, WProspect>();
  for (const p of db.prospects) tsPro.set(p.ref, p);
  const accDrop = new Map<number, number>();
  const proDrop = new Map<WProspect, WProspect>();
  for (const m of db.merges) {
    if (m.entity === "account") accDrop.set(m.drop, m.keep);
    else proDrop.set(m.drop, m.keep);
  }
  const finA = (id: number) => {
    let x = id;
    while (accDrop.has(x)) x = accDrop.get(x)!;
    return db.acc(x);
  };
  const finP = (p: WProspect) => {
    let x = p;
    while (proDrop.has(x)) x = proDrop.get(x)!;
    return x;
  };
  const freshConflicts = new Map<string, string[]>();
  for (const c of db.conflictEvents) {
    const ref = c.entity === "account" ? finA(c.acc).ref : finP(c.pro).ref;
    freshConflicts.set(ref, [...(freshConflicts.get(ref) ?? []), histLine(c.c)]);
  }
  const history = (cls: string, ord: number | null, isNew: boolean, pyKey: string, pyCols: Cols, rec: WAccount | WProspect) => {
    const pyNew = [...linesOf(pyText(pyCols[HISTORY_COL]))].filter((l) => !oldLines(pyKey).has(l));
    const tsNew = freshConflicts.get(rec.ref) ?? [];
    const pySet = new Set(pyNew);
    for (const l of tsNew) if (!pySet.has(l)) add(`${cls}.history_extra`, ord, isNew, "", l);
    const tsSet = new Set(tsNew);
    for (const l of pyNew) {
      if (tsSet.has(l)) continue;
      const h = parseHistoryLine(l);
      if (!("raw" in h) && rec.conflicts.some((c) => c.field === h.field && c.incoming === h.incoming && c.source === h.source)) dev.D1++;
      else add(`${cls}.history_missing`, ord, isNew, l, "");
    }
  };

  // ---- accounts
  const pyAccIds = new Set<number>();
  let comparedAcc = 0;
  for (const e of py.accounts) {
    pyAccIds.add(e.id);
    const cols = "cols" in e ? e.cols : initAcc.get(e.id)!.cols;
    const ref = accRefOf(e.id);
    const ord = ordOfAcc.get(e.id) ?? e.id - maxId;
    const isNew = !initAcc.has(e.id);
    const a = tsAcc.get(ref);
    if (!a) {
      add("account.missing_in_ts", ord, isNew, 1, 0);
      continue;
    }
    comparedAcc++;
    for (const col of ACCOUNT_COLS) {
      const pv = pyText(cols[col]);
      const tv = a.f[col] ?? null;
      if (!sameValue(col, pv, tv)) add(`account.${slug(col)}`, ord, isNew, pv, tv);
    }
    const nPros = db.prospects.filter((p) => p.acc === a.id).length;
    if (Number(pyText(cols["# Prospects"]) ?? 0) !== nPros) add("account.n_prospects", ord, isNew, pyText(cols["# Prospects"]), nPros);
    const nSrc = splitList(a.f.Sources).length;
    if (Number(pyText(cols["# Sources"]) ?? 0) !== nSrc) add("account.n_sources", ord, isNew, pyText(cols["# Sources"]), nSrc);
    // the rolled-up status of the app (own + prospects) is what PY's Status column holds
    let roll: Status = a.own;
    for (const p of db.prospects) if (p.acc === a.id && STATUS_RANK[p.f.Status as Status] > STATUS_RANK[roll]) roll = p.f.Status as Status;
    if (nz(pyText(cols.Status)) !== roll) add("account.status_rollup", ord, isNew, pyText(cols.Status), roll);
    history("account", ord, isNew, `a${e.id}`, cols, a);
  }
  for (const a of db.accounts.values()) {
    const id = built.accId.get(a.ref) ?? maxId + Number(a.ref.slice(8));
    if (!pyAccIds.has(id)) add("account.extra_in_ts", built.accId.has(a.ref) ? (ordOfAcc.get(id) ?? null) : Number(a.ref.slice(8)), a.isNew, 0, 1);
  }

  // ---- prospects
  const pyProIdx = new Set<number>();
  let comparedPro = 0;
  for (const e of py.prospects) {
    pyProIdx.add(e.pidx);
    const cols = "cols" in e ? e.cols : initPro.get(e.pidx)!.cols;
    const ref = proRefOf(e.pidx);
    const ord = ordOfPro.get(e.pidx) ?? e.pidx - nPro + 1;
    const isNew = !initPro.has(e.pidx);
    const p = tsPro.get(ref);
    if (!p) {
      add("prospect.missing_in_ts", ord, isNew, 1, 0);
      continue;
    }
    comparedPro++;
    if (accRefOf(e.acc) !== db.acc(p.acc).ref) add("prospect.account_link", ord, isNew, accRefOf(e.acc), db.acc(p.acc).ref);
    for (const col of PROSPECT_COLS) {
      const pv = pyText(cols[col]);
      const tv = p.f[col] ?? null;
      if (!sameValue(col, pv, tv)) add(`prospect.${slug(col)}`, ord, isNew, pv, tv);
    }
    const a = db.acc(p.acc);
    for (const col of COPY_COLS) {
      const pv = pyText(cols[col]);
      const tv = a.f[col] ?? null;
      if (!sameValue(col, pv, tv)) add(`prospect.copy_${slug(col)}`, ord, isNew, pv, tv);
    }
    history("prospect", ord, isNew, `p${e.pidx}`, cols, p);
  }
  for (const p of db.prospects) {
    const pidx = built.proIdx.get(p.ref) ?? nPro + Number(p.ref.slice(8)) - 1;
    if (!pyProIdx.has(pidx)) add("prospect.extra_in_ts", null, p.isNew, 0, 1);
  }

  // ---- similar_accounts candidates (D5: full sets equal, order free)
  const tsCalls = db.candidates;
  if (tsCalls.length !== py.candidates.length) add("similar.call_count", null, false, py.candidates.length, tsCalls.length);
  const fullOf = new Map<string, Set<string>>();
  py.candidates.forEach((c, i) => {
    const t = tsCalls[i];
    const pySet = new Set(c.list.map(([j, why]) => `${accRefOf(j)}\u0000${why}`));
    fullOf.set(accRefOf(c.acc), pySet);
    if (!t) return;
    const tsSet = new Set(t.list.map(([j, why]) => `${db.accounts.get(j)?.ref ?? refOfDropped(db, j)}\u0000${why}`));
    const tsRef = db.accounts.get(t.acc)?.ref ?? refOfDropped(db, t.acc);
    if (tsRef !== accRefOf(c.acc) || pySet.size !== tsSet.size || [...pySet].some((x) => !tsSet.has(x))) add("similar.candidates", null, true, pySet.size, tsSet.size);
    else if (pySet.size > 3) dev.D5++;
  });

  // ---- reviews (D5 / D8)
  const canon = (r: { entity: string; a: string; b: string; reason: string; aKey: string; bKey: string; aLabel: string; bLabel: string }) =>
    JSON.stringify([r.entity, r.a, r.b, r.reason, r.aKey, r.bKey, r.aLabel, r.bLabel]);
  const pyReviews = py.reviews.map((r) => ({
    entity: r.entity,
    a: r.entity === "account" ? accRefOf(r.a) : proRefOf(r.a),
    b: r.entity === "account" ? accRefOf(r.b) : proRefOf(r.b),
    reason: r.why,
    aKey: r.keyA,
    bKey: r.keyB,
    aLabel: r.descA,
    bLabel: r.descB,
  }));
  const pySet = new Set(pyReviews.map(canon));
  const tsSet = new Set(cs.reviews.create.map(canon));
  const existingKeyPairs = new Set(
    initial.reviews.map((r) => {
      const ka = nz(pyText(r["Key A"])).trim();
      const kb = nz(pyText(r["Key B"])).trim();
      return `${nz(pyText(r["Loại"]))}\u0000${[ka, kb].sort().join("\u0000")}`;
    }),
  );
  const existingIdPairs = new Set(built.snapshot.reviews.map((r) => pairKey(r.entity, r.aId!, r.bId!)));
  const resolveRef = (entity: string, ref: string) => {
    if (entity === "account") {
      const id = built.accId.get(ref);
      return id === undefined ? ref : finalRefOfPyAccount(py, id, accRefOf);
    }
    const pidx = built.proIdx.get(ref);
    return pidx === undefined ? ref : finalRefOfPyProspect(py, pidx, proRefOf);
  };
  const resolvedExisting = new Set([...built.snapshot.reviews].map((r) => pairKey(r.entity, resolveRef(r.entity, r.aId!), resolveRef(r.entity, r.bId!))));
  void existingIdPairs;
  const inFull = (r: { entity: string; a: string; b: string; reason: string }) => r.entity === "account" && (fullOf.get(r.b)?.has(`${r.a}\u0000${r.reason}`) ?? false);
  for (const r of pyReviews) {
    if (tsSet.has(canon(r))) continue;
    if (resolvedExisting.has(pairKey(r.entity, r.a, r.b))) {
      dev.D8++;
      reviewDeviationKeys.add(pairKey(r.entity, r.a, r.b));
    } else if (inFull(r) && (fullOf.get(r.b)?.size ?? 0) > 3) {
      dev.D5++;
      reviewDeviationKeys.add(pairKey(r.entity, r.a, r.b));
    } else add(`review.${r.entity}_missing_in_ts`, null, true, canon(r), "");
  }
  for (const r of cs.reviews.create) {
    if (pySet.has(canon(r))) continue;
    const kind = r.entity === "account" ? "Account" : "Prospect";
    if (existingKeyPairs.has(`${kind}\u0000${[r.aKey, r.bKey].sort().join("\u0000")}`)) {
      dev.D8++;
      reviewDeviationKeys.add(pairKey(r.entity, r.a, r.b));
    } else if (inFull(r) && (fullOf.get(r.b)?.size ?? 0) > 3) {
      dev.D5++;
      reviewDeviationKeys.add(pairKey(r.entity, r.a, r.b));
    } else if (r.entity === "prospect" && r.reason === D16_ALIAS_TAKEN_WHY) {
      dev.D16++;
      reviewDeviationKeys.add(pairKey(r.entity, r.a, r.b));
    } else add(`review.${r.entity}_extra_in_ts`, null, true, "", canon(r));
  }

  // ---- merges, row refs, report
  const tsMerges = db.merges.map((m) => (m.entity === "account" ? `a:${db.accounts.get(m.keep)?.ref ?? refOfDropped(db, m.keep)}<${m.dropRef}` : `p:${m.keep.ref}<${m.dropRef}`));
  const pyMerges = py.merges.map((m) => (m.entity === "account" ? `a:${accRefOf(m.keep)}<${accRefOf(m.drop)}` : `p:${proRefOf(m.keep)}<${proRefOf(m.drop)}`));
  if (tsMerges.join("|") !== pyMerges.join("|")) add("merge.sequence", null, false, pyMerges.length, tsMerges.length);
  const tsRows = new Map(cs.rowRefs.map((r) => [r.row, r]));
  const tsSkipped = new Set(cs.skippedRows.map((r) => r.row));
  for (const r of py.rowRefs) {
    if ("skipped" in r) {
      if (!tsSkipped.has(r.row)) add("rowref.skipped", r.row + 1, false, 1, 0);
      continue;
    }
    const t = tsRows.get(r.row);
    if (!t) add("rowref.missing", r.row + 1, false, 1, 0);
    else {
      if (t.accountRef !== accRefOf(r.acc)) add("rowref.account", r.row + 1, false, accRefOf(r.acc), t.accountRef);
      if ((t.prospectRef ?? null) !== (r.pro === null ? null : proRefOf(r.pro))) add("rowref.prospect", r.row + 1, false, r.pro === null ? "" : proRefOf(r.pro), t.prospectRef ?? "");
    }
  }
  if (cs.rowRefs.length + cs.skippedRows.length !== py.rowRefs.length) add("rowref.count", null, false, py.rowRefs.length, cs.rowRefs.length + cs.skippedRows.length);
  const rep = py.report;
  const pairs: [string, number, number][] = [
    ["rows", rep.rows ?? 0, db.report.rows],
    ["acc_new", rep.acc_new ?? 0, db.report.accNew],
    ["acc_match", rep.acc_match ?? 0, db.report.accMatch],
    ["pro_new", rep.pro_new ?? 0, db.report.proNew],
    ["pro_match", rep.pro_match ?? 0, db.report.proMatch],
    ["review", rep.review ?? 0, db.report.review],
    ["skipped", rep.skipped ?? 0, db.report.skipped],
    ["merged", py.merged, cs.summary.mergedAccounts],
    ["pmerged", py.pmerged, cs.summary.mergedProspects],
  ];
  for (const [k, a, b] of pairs) if (a !== b) add(`report.${k}`, null, false, a, b);

  return {
    mismatches: mm,
    deviations: dev,
    compared: { accounts: comparedAcc, prospects: comparedPro, reviews: pyReviews.length, rows: py.rowRefs.length, candidateCalls: py.candidates.length, merges: py.merges.length },
    reviewDeviationKeys,
  };
}

function refOfDropped(db: MergeDb, id: number): string {
  const m = db.merges.find((x) => x.entity === "account" && x.drop === id);
  return m?.dropRef ?? `?${id}`;
}

function finalRefOfPyAccount(py: FinalRun, id: number, refOf: (id: number) => string): string {
  let x = id;
  const drop = new Map(py.merges.filter((m) => m.entity === "account").map((m) => [m.drop, m.keep]));
  while (drop.has(x)) x = drop.get(x)!;
  return refOf(x);
}

function finalRefOfPyProspect(py: FinalRun, pidx: number, refOf: (p: number) => string): string {
  let x = pidx;
  const drop = new Map(py.merges.filter((m) => m.entity === "prospect").map((m) => [m.drop, m.keep]));
  while (drop.has(x)) x = drop.get(x)!;
  return refOf(x);
}
