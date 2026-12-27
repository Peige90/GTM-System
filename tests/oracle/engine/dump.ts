// PY state dumps (tests/oracle/engine_wrapper.py) and the Snapshot the TS engine
// starts from. The Snapshot is built from what DB.__init__ loaded, so both
// engines start from the same state; the workbook → database conversion itself
// (migrate-excel, D10) is gate G3. Values keep PY's text: a float cell prints as
// Python does ("250.0"), so the engine is compared without the D6 noise; the
// number of such cells is counted (`d6Cells`) as the migration's D6 exposure.
import { ACCOUNT_FIELD_OF, HISTORY_COL, KEY_ALIAS_COL, PROSPECT_FIELD_OF, TAGS_COL, splitList } from "../../../src/domain/engine/db";
import { pyFloatRepr } from "../../../src/domain/normalize";
import type { Snapshot, SnapshotAccount, SnapshotProspect, SnapshotReview } from "../../../src/domain/snapshot";
import { parseHistoryLine } from "../../../src/domain/timeline";
import { STATUS_RANK, type Status } from "../../../src/domain/vocab";

export type Typed =
  | { t: "none" }
  | { t: "str"; v: string }
  | { t: "int"; v: number }
  | { t: "float"; v: number | "nan" | "inf" | "-inf" }
  | { t: "bool"; v: boolean }
  | { t: "date" | "datetime"; v: string };

export type Cols = Record<string, Typed>;
export type DumpAccount = { id: number; oldKey: string; cols: Cols };
export type DumpProspect = { pidx: number; acc: number; oldKey: string; cols: Cols };
export type InitialDump = {
  accounts: DumpAccount[];
  prospects: DumpProspect[];
  reviews: Record<string, Typed>[];
  extraAccountCols: string[];
  extraProspectCols: string[];
  /** Deals in sheet order (`acc` = PY account id, null for an orphan). */
  deals?: { acc: number | null; cols: Cols }[];
};

export type FinalRun = {
  name: string;
  accounts: ({ id: number; same: true } | { id: number; cols: Cols })[];
  prospects: ({ pidx: number; acc: number; same: true } | { pidx: number; acc: number; cols: Cols })[];
  reviews: { entity: "account" | "prospect"; a: number; b: number; why: string; keyA: string; keyB: string; descA: string; descB: string }[];
  merges: { entity: "account" | "prospect"; keep: number; drop: number; why: string; dropKeyAtMerge: string; dropOldKey: string; dropLabel: string }[];
  candidates: { acc: number; list: [number, string][] }[];
  rowRefs: ({ row: number; acc: number; pro: number | null } | { row: number; skipped: true })[];
  report: { rows: number; acc_new: number; acc_match: number; pro_new: number; pro_match: number; review: number; skipped: number };
  reviewAnswers: { yes: number; no: number };
  merged: number;
  pmerged: number;
};

/** PY value as the engine's text: what PY's str() gives, None as null. */
export function pyText(e: Typed | undefined): string | null {
  if (!e || e.t === "none") return null;
  switch (e.t) {
    case "str":
      return e.v;
    case "int":
      return String(e.v);
    case "float":
      return typeof e.v === "number" ? pyFloatRepr(e.v) : e.v;
    case "bool":
      return e.v ? "True" : "False";
    case "date":
      return e.v;
    case "datetime":
      return e.v.slice(0, 10); // s(datetime) (PY 29)
  }
}

/** A cell the app's s() prints differently from PY (D6: integral float). */
export const isD6Cell = (e: Typed | undefined): boolean => e?.t === "float" && typeof e.v === "number" && Number.isInteger(e.v) && Math.abs(e.v) < 1e16;

export const accountUuid = (i: number) => `00000001-0000-4000-8000-${i.toString(16).padStart(12, "0")}`;
export const prospectUuid = (i: number) => `00000002-0000-4000-8000-${i.toString(16).padStart(12, "0")}`;

const YES = ["yes", "y", "co", "có", "ok", "x"];
const NO = ["no", "n", "khong", "không", "ko"];
const isStatus = (v: string | null): v is Status => v !== null && Object.prototype.hasOwnProperty.call(STATUS_RANK, v);

export type BuiltSnapshot = {
  snapshot: Snapshot;
  /** PY account id → snapshot uuid. */
  accRef: Map<number, string>;
  accId: Map<string, number>;
  /** PY prospect index → snapshot uuid. */
  proRef: Map<number, string>;
  proIdx: Map<string, number>;
  /** Review answers PY applies before the rows (apply_review_answers, 689). */
  merges: { entity: "account" | "prospect"; keepId: string; dropId: string; reviewId: null }[];
  counts: Record<string, number>;
};

/** The Snapshot equivalent to PY's loaded DB (account order = dict order; seq = position). */
export function snapshotFromDump(d: InitialDump): BuiltSnapshot {
  const counts: Record<string, number> = { d6Cells: 0, statusOutOfVocab: 0, rawHistoryLines: 0, rawOnlyHistoryWithoutFlag: 0, reviewsUnresolved: 0 };
  const accRef = new Map<number, string>();
  const accId = new Map<string, number>();
  const proRef = new Map<number, string>();
  const proIdx = new Map<string, number>();
  const conflicts: Snapshot["conflicts"] = [];
  const history = (ref: string, pref: string | null, cols: Cols, flag: string | null) => {
    const lines = (pyText(cols[HISTORY_COL]) ?? "").trim().split("\n").filter((x) => x);
    let parsed = 0;
    for (const line of lines) {
      const h = parseHistoryLine(line);
      if ("raw" in h) counts.rawHistoryLines!++;
      else {
        parsed++;
        conflicts.push({ accountId: ref, prospectId: pref, field: h.field, incoming: h.incoming, source: h.source });
      }
    }
    if (lines.length && !parsed && !(flag ?? "").includes("Dữ liệu khác nhau")) counts.rawOnlyHistoryWithoutFlag!++;
  };
  const accounts: SnapshotAccount[] = d.accounts.map((a, i) => {
    const ref = accountUuid(i + 1);
    accRef.set(a.id, ref);
    accId.set(ref, a.id);
    for (const e of Object.values(a.cols)) if (isD6Cell(e)) counts.d6Cells!++;
    const fields: Record<string, string | null> = {};
    for (const [col, fid] of ACCOUNT_FIELD_OF) if (fid !== "sources" && fid !== "data_flags" && fid !== "own_status") fields[fid] = pyText(a.cols[col]);
    const st = pyText(a.cols.Status);
    if (st !== null && st !== "" && !isStatus(st)) counts.statusOutOfVocab!++;
    history(ref, null, a.cols, pyText(a.cols["Data flag"]));
    return {
      id: ref,
      key: a.oldKey,
      seq: i + 1,
      fields,
      // PY's Status column is both: the stored rollup and, at migration, own_status (M2.2).
      ownStatus: isStatus(st) ? st : "Target",
      status: isStatus(st) ? st : "Target",
      lastTouch: pyText(a.cols["Last touch"]),
      sources: splitList(pyText(a.cols.Sources)),
      dataFlags: splitList(pyText(a.cols["Data flag"])),
      lockedFields: [],
      tags: splitList(pyText(a.cols[TAGS_COL])),
    };
  });
  const accountAliases: Snapshot["accountAliases"] = [];
  d.accounts.forEach((a) => {
    for (const raw of (pyText(a.cols[KEY_ALIAS_COL]) ?? "").split(";")) {
      const al = raw.trim();
      if (al) accountAliases.push({ aliasKey: al, accountId: accRef.get(a.id)! });
    }
  });
  const prospects: SnapshotProspect[] = d.prospects.map((p, i) => {
    const ref = prospectUuid(i + 1);
    proRef.set(p.pidx, ref);
    proIdx.set(ref, p.pidx);
    for (const e of Object.values(p.cols)) if (isD6Cell(e)) counts.d6Cells!++;
    const fields: Record<string, string | null> = {};
    for (const [col, fid] of PROSPECT_FIELD_OF) if (fid !== "sources" && fid !== "data_flags" && fid !== "status") fields[fid] = pyText(p.cols[col]);
    const st = pyText(p.cols.Status);
    if (st !== null && st !== "" && !isStatus(st)) counts.statusOutOfVocab!++;
    history(accRef.get(p.acc)!, ref, p.cols, pyText(p.cols["Data flag"]));
    return {
      id: ref,
      key: p.oldKey,
      accountId: accRef.get(p.acc)!,
      seq: i + 1,
      fields,
      status: isStatus(st) ? st : "Target",
      sources: splitList(pyText(p.cols.Sources)),
      dataFlags: splitList(pyText(p.cols["Data flag"])),
      lockedFields: [],
      tags: [],
    };
  });
  // Reviews as apply_review_answers (689-712) reads them: by the keys stored at load.
  const key2acc = new Map<string, number>();
  for (const a of d.accounts) if (a.oldKey) key2acc.set(a.oldKey, a.id);
  const key2pro = new Map<string, number>();
  for (const p of d.prospects) if (p.oldKey) key2pro.set(p.oldKey, p.pidx);
  const reviews: SnapshotReview[] = [];
  const merges: BuiltSnapshot["merges"] = [];
  const goneAcc = new Set<number>();
  d.reviews.forEach((r, i) => {
    const kind = pyText(r["Loại"]);
    if (kind !== "Account" && kind !== "Prospect") return;
    const status = pyText(r["Trạng thái"]) ?? "";
    if (status.startsWith("Đã gộp") || status.startsWith("Không tìm thấy")) return;
    const ans = (pyText(r["Gộp? (Yes/No)"]) ?? "").trim().toLowerCase();
    const ka = (pyText(r["Key A"]) ?? "").trim();
    const kb = (pyText(r["Key B"]) ?? "").trim();
    let aRef: string | undefined;
    let bRef: string | undefined;
    if (kind === "Account") {
      const ia = key2acc.get(ka);
      const ib = key2acc.get(kb);
      if (ia === undefined || ib === undefined || ia === ib || goneAcc.has(ia) || goneAcc.has(ib)) {
        counts.reviewsUnresolved!++;
        return;
      }
      aRef = accRef.get(ia);
      bRef = accRef.get(ib);
      if (!status.startsWith("Giữ riêng") && YES.includes(ans)) {
        goneAcc.add(ib);
        merges.push({ entity: "account", keepId: aRef!, dropId: bRef!, reviewId: null });
        return;
      }
    } else {
      const pa = key2pro.get(ka);
      const pb = key2pro.get(kb);
      if (pa === undefined || pb === undefined || pa === pb) {
        counts.reviewsUnresolved!++;
        return;
      }
      aRef = proRef.get(pa);
      bRef = proRef.get(pb);
      if (!status.startsWith("Giữ riêng") && YES.includes(ans)) {
        merges.push({ entity: "prospect", keepId: aRef!, dropId: bRef!, reviewId: null });
        return;
      }
    }
    const decision = status.startsWith("Giữ riêng") || NO.includes(ans) ? "no" : "pending";
    reviews.push({ id: `00000003-0000-4000-8000-${(i + 1).toString(16).padStart(12, "0")}`, entity: kind === "Account" ? "account" : "prospect", aId: aRef!, bId: bRef!, aKey: ka, bKey: kb, decision });
  });
  return {
    snapshot: { dataVersion: 1, accounts, prospects, accountAliases, prospectAliases: [], reviews, conflicts, researchHashes: [] },
    accRef,
    accId,
    proRef,
    proIdx,
    merges,
    counts,
  };
}
