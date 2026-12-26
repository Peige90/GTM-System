// D9 (PLAN §3.4): import of a file the app exported (M6: sheets Accounts,
// Prospects, Deals with the workbook columns, plus `Campaign / List` at the end
// of Prospects). Its own engine function, not a mode of ingest_file (G2
// Architect): rows are matched by their stored key (Account key / Prospect key)
// or an alias of it, and each column maps 1:1 onto the field of the same name.
//   - computed columns (#…, Deal value USD), History, Sources, Data flag and the
//     account columns copied onto Prospects are ignored; the Deals sheet is skipped;
//   - nothing is appended to Notes, no Source is added, no research entry (D15);
//   - Accounts › Status equal to the rolled-up status of the snapshot (before
//     the batch) is ignored, otherwise it raises own_status like an import (D4);
//     Prospects › Status raises the prospect's status the same way;
//   - Last touch follows D12 (max of stored and file), compared with own_last_touch;
//   - Key phụ adds account aliases (never removes); Campaign / List adds tags;
//   - cells are read with s() (D6: an integral number has no ".0").
// Re-importing an unedited export yields an empty ChangeSet (AC-12).
// Decisions where PLAN is silent (G3, marked in the gate report): an empty cell
// never clears a stored value; a row with an unknown key creates a record (an
// account) or is skipped as `unknown_account` (a prospect whose account is
// unknown); a prospect never moves account; the rows do not mark accounts as
// touched (Segment/Region are only re-derived when finalize always does).
// Pure: no I/O, no clock.
import type { ChangeSet } from "../changeset";
import { ACC_COLS, ACCOUNT_FIELDS, PRO_COLS, PROSPECT_FIELDS, PROSPECT_TAGS_COL } from "../fields";
import { type Cell, s, todate } from "../normalize";
import type { Snapshot } from "../snapshot";
import { STATUS_RANK } from "../vocab";
import { ACCOUNT_FIELD_OF, HISTORY_COL, KEY_ALIAS_COL, MergeDb, PROSPECT_FIELD_OF, TAGS_COL, type WAccount, type WProspect, addListText, rank, splitList } from "./db";
import { capturePreFinalize, emitChangeSet } from "./emit";
import type { EngineTable, RowOutcome } from "./ingest";

export const APP_EXPORT_SHEETS = { accounts: "Accounts", prospects: "Prospects", deals: "Deals" } as const;

/** Account columns that are never written from an export (computed, derived from events or lists the engine owns). */
const ACCOUNT_IGNORED = new Set<string>(["Account key", KEY_ALIAS_COL, TAGS_COL, "# Prospects", "# Deals", "Deal value USD", "# Sources", HISTORY_COL, "Sources", "Data flag", "Status", "Last touch"]);
/** Prospect columns that are never written: the key, the account copies (SPEC §2), History, lists. */
const PROSPECT_IGNORED = new Set<string>(["Prospect key", "Account key", "Company", "Segment", "Country", "Industry", "Business line", HISTORY_COL, "Sources", "Data flag", "Status", "Last touch"]);
const DATE_COLS = new Set<string>([...ACCOUNT_FIELDS, ...PROSPECT_FIELDS].filter((f) => f.kind === "date").map((f) => f.excel));

/** A file is an app export when it has an Accounts and a Prospects sheet whose headers hold every workbook column. */
export function isAppExport(tables: readonly EngineTable[]): boolean {
  const has = (sheet: string, cols: readonly string[]) => tables.some((t) => t.sheet === sheet && cols.every((c) => t.headers.includes(c)));
  return has(APP_EXPORT_SHEETS.accounts, ACC_COLS) && has(APP_EXPORT_SHEETS.prospects, PRO_COLS);
}

export type AppExportContext = { snapshot: Snapshot; sourceLabel: string };

type Row = (col: string) => Cell;

/** D9 import of an app export: the tables of the file in reader order (Deals and any other sheet are skipped). */
export function ingestAppExport(tables: readonly EngineTable[], ctx: AppExportContext): ChangeSet {
  const db = new MergeDb(ctx.snapshot);
  const src = ctx.sourceLabel;
  const accountByKey = new Map<string, WAccount>();
  const accountByRef = new Map<string, WAccount>();
  for (const a of db.accounts.values()) {
    accountByKey.set(a.oldKey, a);
    accountByRef.set(a.ref, a);
  }
  for (const al of ctx.snapshot.accountAliases) {
    const a = accountByRef.get(al.accountId);
    if (a && !accountByKey.has(al.aliasKey)) accountByKey.set(al.aliasKey, a);
  }
  const prospectByKey = new Map<string, WProspect>();
  const prospectByRef = new Map(db.prospects.map((p) => [p.ref, p]));
  for (const p of db.prospects) prospectByKey.set(p.oldKey, p);
  for (const al of ctx.snapshot.prospectAliases) {
    const p = prospectByRef.get(al.prospectId);
    const k = al.kind === "li" ? `li:${al.value}` : al.value;
    if (p && !prospectByKey.has(k)) prospectByKey.set(k, p);
  }
  const accountTags = new Map(ctx.snapshot.accounts.map((a) => [a.id, new Set(a.tags)]));
  const rolledStatus = new Map(ctx.snapshot.accounts.map((a) => [a.id, a.status]));
  const prospectTags = new Map(ctx.snapshot.prospects.map((p) => [p.id, new Set(p.tags)]));
  const tagAdds: { entity: "account" | "prospect"; rec: WAccount | WProspect; tagName: string }[] = [];
  const tagSeen = new Set<string>();

  const rows: RowOutcome[] = [];
  let rowNo = 0;
  const accountsTable = tables.find((t) => t.sheet === APP_EXPORT_SHEETS.accounts);
  const prospectsTable = tables.find((t) => t.sheet === APP_EXPORT_SHEETS.prospects);
  for (const t of tables) {
    const reader = (r: readonly Cell[]): Row => {
      const at = new Map(t.headers.map((h, i) => [h, i] as const));
      return (col) => {
        const i = at.get(col);
        return i === undefined || i >= r.length ? null : r[i];
      };
    };
    for (const body of t.body) {
      const n = rowNo++;
      if (t === accountsTable) {
        db.report.rows++;
        rows.push({ row: n, ...accountRow(reader(body)), skipped: false });
      } else if (t === prospectsTable) {
        db.report.rows++;
        const out = prospectRow(reader(body), t.headers.includes(PROSPECT_TAGS_COL));
        rows.push(out ? { row: n, acc: out.acc, pro: out.pro, skipped: false } : { row: n, acc: null, pro: null, skipped: true, reason: "unknown_account" });
        if (!out) db.report.skipped++;
      }
      // Deals and any other sheet: skipped (D9), not counted as rows.
    }
  }

  function setField(rec: WAccount | WProspect, entity: "account" | "prospect", col: string, fid: string | undefined, raw: Cell): void {
    const v = DATE_COLS.has(col) ? (todate(raw) ?? s(raw)) : s(raw);
    if (!v || fid === undefined) return;
    const cur = rec.f[col];
    if (s(cur) === v) return;
    const target = entity === "account" ? { entity: "account" as const, a: rec as WAccount } : { entity: "prospect" as const, p: rec as WProspect };
    if (rec.locked.has(fid)) db.addConflict(target, col, cur, v, src);
    else rec.f[col] = v;
  }

  function lastTouch(rec: WAccount | WProspect, entity: "account" | "prospect", fid: string, raw: Cell): void {
    const d = todate(raw);
    const cur = todate(rec.f["Last touch"]);
    if (!d || (cur && d <= cur)) return;
    const target = entity === "account" ? { entity: "account" as const, a: rec as WAccount } : { entity: "prospect" as const, p: rec as WProspect };
    if (rec.locked.has(fid)) db.addConflict(target, "Last touch", rec.f["Last touch"], d, src);
    else rec.f["Last touch"] = d;
  }

  function tags(rec: WAccount | WProspect, entity: "account" | "prospect", have: Set<string> | undefined, raw: Cell): void {
    for (const name of splitList(s(raw))) {
      const id = `${entity}\u0000${entity === "account" ? (rec as WAccount).id : (rec as WProspect).n}\u0000${name}`;
      if (have?.has(name) || tagSeen.has(id)) continue;
      tagSeen.add(id);
      tagAdds.push({ entity, rec, tagName: name });
    }
  }

  function accountRow(get: Row): { acc: number; pro: null } {
    const key = s(get("Account key"));
    let a = key ? accountByKey.get(key) : undefined;
    if (a) db.report.accMatch++;
    else {
      a = db.createAccount(s(get("Company")));
      db.report.accNew++;
      if (key) accountByKey.set(key, a);
    }
    for (const col of ACC_COLS) if (!ACCOUNT_IGNORED.has(col)) setField(a, "account", col, ACCOUNT_FIELD_OF.get(col), get(col));
    const st = s(get("Status"));
    // D9: the export writes the rolled-up status; equal to the snapshot's rollup means "not edited".
    const rolled = a.isNew ? null : rolledStatus.get(a.ref);
    if (Object.prototype.hasOwnProperty.call(STATUS_RANK, st) && st !== rolled) db.raiseStatus({ entity: "account", a }, st, src);
    lastTouch(a, "account", "own_last_touch", get("Last touch"));
    for (const al of splitList(s(get(KEY_ALIAS_COL)))) {
      if (al === a.oldKey || accountByKey.get(al) === a) continue;
      const next = addListText(a.f[KEY_ALIAS_COL], al);
      if (next !== null) a.f[KEY_ALIAS_COL] = next;
    }
    tags(a, "account", a.isNew ? undefined : accountTags.get(a.ref), get(TAGS_COL));
    return { acc: a.id, pro: null };
  }

  function prospectRow(get: Row, withTags: boolean): { acc: number; pro: WProspect } | null {
    const key = s(get("Prospect key"));
    let p = key ? prospectByKey.get(key) : undefined;
    if (p) db.report.proMatch++;
    else {
      const a = accountByKey.get(s(get("Account key")));
      if (!a) return null;
      p = db.createProspect(a.id);
      if (key) prospectByKey.set(key, p);
    }
    for (const col of PRO_COLS) if (!PROSPECT_IGNORED.has(col)) setField(p, "prospect", col, PROSPECT_FIELD_OF.get(col), get(col));
    const st = s(get("Status"));
    if (Object.prototype.hasOwnProperty.call(STATUS_RANK, st) && rank(st) > rank(p.f.Status)) db.raiseStatus({ entity: "prospect", p }, st, src);
    lastTouch(p, "prospect", "last_touch", get("Last touch"));
    if (withTags) tags(p, "prospect", p.isNew ? undefined : prospectTags.get(p.ref), get(PROSPECT_TAGS_COL));
    return { acc: p.acc, pro: p };
  }

  const pre = capturePreFinalize(db);
  const [merged, pmerged] = db.finalize();
  const cs = emitChangeSet({ db, rows, merged, pmerged, pre, aliasReason: "import" });
  // Tags (PY has no tag rule on import; the app keeps the export's Campaign / List), on the records kept.
  const finalRef = new Map<string, string>();
  const outcomeOf = new Map(rows.map((x) => [x.row, x]));
  for (const r of cs.rowRefs) {
    const out = outcomeOf.get(r.row)!;
    if (out.acc !== null) finalRef.set(`a:${out.acc}`, r.accountRef);
    if (out.pro) finalRef.set(`p:${out.pro.n}`, r.prospectRef!);
  }
  const ensure = new Set<string>();
  const added = new Set<string>();
  for (const x of tagAdds) {
    const ref = x.entity === "account" ? finalRef.get(`a:${(x.rec as WAccount).id}`) : finalRef.get(`p:${(x.rec as WProspect).n}`);
    if (!ref || added.has(`${x.entity}\u0000${ref}\u0000${x.tagName}`)) continue;
    added.add(`${x.entity}\u0000${ref}\u0000${x.tagName}`);
    ensure.add(x.tagName);
    cs.tags.add.push({ entity: x.entity, ref, tagName: x.tagName });
  }
  cs.tags.ensure = [...ensure];
  return cs;
}
