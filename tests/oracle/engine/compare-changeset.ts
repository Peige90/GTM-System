// ChangeSet comparison: the TS engine's ChangeSet against the one the B′
// wrapper (engine_wrapper.run_changeset: vendored PY engine on the same
// Snapshot and rows) emits. Same ref space on both sides (snapshot uuids, temp
// ids in creation order). Deviation-aware like the state comparison:
//   D1 a PY field_conflict the TS engine skipped because the record already had
//      the same (field, incoming, source) — B′ rebuilds History from the
//      Snapshot without the old value (snapshot.conflicts has no `current`), so
//      PY's own text dedup cannot see those;
//   D5/D8 review pairs the state comparison of the same run explained;
//   D16 prospect aliases (PY has none) of prospects that kept a merge.
import type { ChangeSet } from "../../../src/domain/changeset";
import type { MergeDb } from "../../../src/domain/engine/db";
import { pairKey } from "../../../src/domain/engine/db";
import type { Mismatch } from "./compare-state";

type Ev = ChangeSet["events"][number];

const sortKeys = (v: unknown): unknown =>
  Array.isArray(v) ? v.map(sortKeys) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortKeys((v as Record<string, unknown>)[k])])) : v;
const canon = (v: unknown) => JSON.stringify(sortKeys(v));

function multisetDiff<T>(a: T[], b: T[], key: (x: T) => string): { onlyA: T[]; onlyB: T[] } {
  const count = new Map<string, number>();
  for (const x of b) count.set(key(x), (count.get(key(x)) ?? 0) + 1);
  const onlyA: T[] = [];
  for (const x of a) {
    const k = key(x);
    const n = count.get(k) ?? 0;
    if (n > 0) count.set(k, n - 1);
    else onlyA.push(x);
  }
  const left = new Map<string, number>();
  for (const x of a) left.set(key(x), (left.get(key(x)) ?? 0) + 1);
  const onlyB: T[] = [];
  for (const x of b) {
    const k = key(x);
    const n = left.get(k) ?? 0;
    if (n > 0) left.set(k, n - 1);
    else onlyB.push(x);
  }
  return { onlyA, onlyB };
}

export function compareChangeSets(ts: ChangeSet, py: ChangeSet, db: MergeDb, reviewDeviationKeys: Set<string>): { mismatches: Mismatch[]; deviations: { D1: number; D5D8: number; D16: number } } {
  const mm: Mismatch[] = [];
  const dev = { D1: 0, D5D8: 0, D16: 0 };
  const add = (cls: string, a: unknown, b: unknown) => mm.push({ cls, ordinal: null, isNew: false, py: canon(a), ts: canon(b) });
  const section = <T>(name: string, a: T[], b: T[], key: (x: T) => string) => {
    const { onlyA, onlyB } = multisetDiff(a, b, key);
    for (const x of onlyA) add(`changeset.${name}_missing_in_ts`, x, "");
    for (const x of onlyB) add(`changeset.${name}_extra_in_ts`, "", x);
  };
  section("account_create", py.accounts.create, ts.accounts.create, canon);
  section("account_update", py.accounts.update, ts.accounts.update, canon);
  section("prospect_create", py.prospects.create, ts.prospects.create, canon);
  section("prospect_update", py.prospects.update, ts.prospects.update, canon);
  if (canon(py.merges) !== canon(ts.merges)) add("changeset.merges", py.merges, ts.merges);
  section("alias_account", py.aliases.account, ts.aliases.account, canon);
  // D16: PY has no prospect aliases; every TS one must come from a prospect merge of this run.
  const mergedPro = new Set(db.merges.filter((m) => m.entity === "prospect").map((m) => m.keep.ref));
  for (const al of py.aliases.prospect) add("changeset.alias_prospect_missing_in_ts", al, "");
  for (const al of ts.aliases.prospect) {
    if (mergedPro.has(al.prospectRef) || db.prospects.some((p) => p.ref === al.prospectRef && db.merges.some((m) => m.entity === "prospect" && m.keep === p))) dev.D16++;
    else add("changeset.alias_prospect_extra_in_ts", "", al);
  }
  section("tags", [...py.tags.ensure, ...py.tags.add.map(canon), ...py.tags.remove.map(canon)], [...ts.tags.ensure, ...ts.tags.add.map(canon), ...ts.tags.remove.map(canon)], String);
  if (canon(py.rowRefs) !== canon(ts.rowRefs)) add("changeset.row_refs", py.rowRefs.length, ts.rowRefs.length);
  if (canon(py.skippedRows) !== canon(ts.skippedRows)) add("changeset.skipped_rows", py.skippedRows.length, ts.skippedRows.length);
  if (canon(py.summary) !== canon(ts.summary)) add("changeset.summary", py.summary, ts.summary);

  const rv = multisetDiff(py.reviews.create, ts.reviews.create, canon);
  for (const [side, list] of [["missing_in_ts", rv.onlyA], ["extra_in_ts", rv.onlyB]] as const) {
    for (const r of list) {
      if (reviewDeviationKeys.has(pairKey(r.entity, r.a, r.b))) dev.D5D8++;
      else add(`changeset.review_${side}`, side === "missing_in_ts" ? r : "", side === "extra_in_ts" ? r : "");
    }
  }

  const conflictsOf = new Map<string, { field: string; incoming: string; source: string }[]>();
  for (const a of db.accounts.values()) conflictsOf.set(`${a.ref}|`, a.conflicts);
  for (const p of db.prospects) conflictsOf.set(`${db.acc(p.acc).ref}|${p.ref}`, p.conflicts);
  const evs = (cs: ChangeSet): Ev[] => cs.events;
  const { onlyA, onlyB } = multisetDiff(evs(py), evs(ts), canon);
  for (const e of onlyA) {
    const p = e.payload as { field?: string; incoming?: string; source?: string };
    const known = e.type === "field_conflict" && p.field !== undefined && (conflictsOf.get(`${e.accountRef}|${e.prospectRef ?? ""}`) ?? []).some((c) => c.field === p.field && c.incoming === p.incoming && c.source === p.source);
    if (known) dev.D1++;
    else add(`changeset.event_${e.type}_missing_in_ts`, e, "");
  }
  for (const e of onlyB) add(`changeset.event_${e.type}_extra_in_ts`, "", e);
  return { mismatches: mm, deviations: dev };
}
