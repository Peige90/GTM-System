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
// A key that matches nothing (edited since the export) falls back to PY's own
// matching (find_or_create / upsert_prospect lookup), never a silent duplicate;
// only a row that carried a key may also match by name + country without its
// website. On every such fallback match (domain, Key phụ, name + country; for a
// prospect: LinkedIn, email, same name) the identity columns only fill an empty
// cell — a different value becomes a field_conflict, as PY only fills empty
// cells (G3 review follow-up, G4). An edited key that names several accounts
// with the same name + country is not guessed (PY keeps the last one): the row
// becomes a new account with a review against each candidate (G4).
// Decisions where PLAN is silent (G3, marked in the gate report): an empty cell
// never clears a stored value; a prospect never moves account (a row placing it
// elsewhere is reported as `account_mismatch`); the rows do not mark accounts as
// touched (Segment/Region are only re-derived when finalize always does).
// Pure: no I/O, no clock.
import type { ChangeSet } from "../changeset";
import { ACC_COLS, ACCOUNT_FIELDS, PRO_COLS, PROSPECT_FIELDS, PROSPECT_TAGS_COL } from "../fields";
import { liKey } from "../keys";
import { type Cell, s, todate } from "../normalize";
import type { Snapshot } from "../snapshot";
import { STATUS_RANK } from "../vocab";
import { ACCOUNT_FIELD_OF, HISTORY_COL, KEY_ALIAS_COL, MergeDb, PROSPECT_FIELD_OF, SAME_NAME_WHY, TAGS_COL, type WAccount, type WProspect, addListText, rank, splitList } from "./db";
import { capturePreFinalize, emitChangeSet } from "./emit";
import type { EngineTable, RowOutcome, SkipReason } from "./ingest";

export const APP_EXPORT_SHEETS = { accounts: "Accounts", prospects: "Prospects", deals: "Deals" } as const;

/** Account columns that are never written from an export (computed, derived from events or lists the engine owns). */
const ACCOUNT_IGNORED = new Set<string>(["Account key", KEY_ALIAS_COL, TAGS_COL, "# Prospects", "# Deals", "Deal value USD", "# Sources", HISTORY_COL, "Sources", "Data flag", "Status", "Last touch"]);
/** Prospect columns that are never written: the key, the account copies (SPEC §2), History, lists. */
const PROSPECT_IGNORED = new Set<string>(["Prospect key", "Account key", "Company", "Segment", "Country", "Industry", "Business line", HISTORY_COL, "Sources", "Data flag", "Status", "Last touch"]);
/** The columns account_key reads (PY 244). */
const KEY_COLS = new Set<string>(["Website", "Company", "Country"]);
/** The columns prospect_key reads (PY 255) and upsert_prospect matches on. */
const PROSPECT_KEY_COLS = new Set<string>(["Full name", "LinkedIn", "Email"]);
/** Review reason of an edited-key row whose name + country names several accounts (G4; PY's own reasons are Vietnamese). */
export const AMBIGUOUS_KEY_WHY = "Cùng tên + country với nhiều công ty (key trong file export đã đổi)";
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
        const out = accountRow(reader(body));
        if ("skip" in out) db.report.skipped++;
        rows.push("skip" in out ? { row: n, acc: null, pro: null, skipped: true, reason: out.skip } : { row: n, acc: out.acc, pro: null, skipped: false });
      } else if (t === prospectsTable) {
        db.report.rows++;
        const out = prospectRow(reader(body), t.headers.includes(PROSPECT_TAGS_COL));
        if ("skip" in out) db.report.skipped++;
        rows.push("skip" in out ? { row: n, acc: null, pro: null, skipped: true, reason: out.skip } : { row: n, acc: out.acc, pro: out.pro, skipped: false });
      }
      // Deals and any other sheet: skipped (D9), not counted as rows.
    }
  }

  /** `conflictOnly` (identity columns of a fallback match): an empty cell is filled, a differing value is a field_conflict, never written. */
  function setField(rec: WAccount | WProspect, entity: "account" | "prospect", col: string, fid: string | undefined, raw: Cell, conflictOnly = false): void {
    const v = DATE_COLS.has(col) ? (todate(raw) ?? s(raw)) : s(raw);
    if (!v || fid === undefined) return;
    const cur = rec.f[col];
    if (s(cur) === v) return;
    const target = entity === "account" ? { entity: "account" as const, a: rec as WAccount } : { entity: "prospect" as const, p: rec as WProspect };
    if (rec.locked.has(fid) || (conflictOnly && s(cur) !== "")) db.addConflict(target, col, cur, v, src);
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

  /**
   * Accounts sheet row: the stored key or an alias of it; otherwise PY's own
   * matching (match_account: domain, Key phụ, name + country; for a row whose key
   * was edited since the export, then name + country without the row's website,
   * with Website / Company / Country kept as conflicts) so an edited key
   * (e.g. a new website, which leaves no alias, §3.3) never yields a duplicate,
   * and a new account gets PY's similar-account reviews. No company → D14 skip.
   */
  function accountRow(get: Row): { acc: number } | { skip: SkipReason } {
    const key = s(get("Account key"));
    let a = key ? accountByKey.get(key) : undefined;
    let created = false;
    let fallback = false;
    let ambiguous: number[] = [];
    if (a) db.report.accMatch++;
    else {
      const company = s(get("Company"));
      if (!company) return { skip: "missing_company" };
      const rec = { Company: company, Website: s(get("Website")), Country: s(get("Country")), _email: "" };
      let [iid] = db.matchAccount(rec);
      // Edited key: the row HAD a key when exported and it matches nothing now, so the record's
      // website (part of the key) may have been changed since — a new website changes the key and
      // leaves no alias (§3.3). Only then, match by name + country without the row's website. A row
      // without a key takes PY's own path: PY's "same name, different domain = different company"
      // guard stands. Several candidates with that name + country: no guess (a new account + reviews).
      if (iid === null && key) {
        const loose = { ...rec, Website: "" };
        const [found, how] = db.matchAccount(loose);
        const cands = how === "tên + country" ? db.nameCountryCandidates(loose) : [];
        if (cands.length > 1) ambiguous = cands;
        else iid = found;
      }
      if (iid !== null) {
        db.report.accMatch++;
        fallback = true;
      } else {
        iid = db.createAccount(company).id;
        db.report.accNew++;
        created = true;
      }
      a = db.acc(iid);
      if (key) accountByKey.set(key, a);
    }
    // Every fallback match keeps the record's identity: Website / Company / Country only fill empty cells.
    for (const col of ACC_COLS) if (!ACCOUNT_IGNORED.has(col)) setField(a, "account", col, ACCOUNT_FIELD_OF.get(col), get(col), fallback && KEY_COLS.has(col));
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
    db.indexAcc(a);
    if (created) {
      const similar = db.similarAccountsAll(a.id).slice(0, 3);
      for (const [j, why] of similar) db.addReview("Account", j, a.id, why);
      for (const j of ambiguous) if (!similar.some(([x]) => x === j)) db.addReview("Account", j, a.id, AMBIGUOUS_KEY_WHY);
    }
    return { acc: a.id };
  }

  /**
   * Prospects sheet row: the stored key or an alias of it; otherwise PY's
   * upsert_prospect lookup (LinkedIn, email, same name on the account) inside the
   * account the row names (its key, an alias, or PY's account match). A prospect
   * found under another account than the row's is reported (`account_mismatch`)
   * and left alone; a row with no account, or no name / LinkedIn / email for a new
   * prospect, is skipped with its reason.
   */
  function prospectRow(get: Row, withTags: boolean): { acc: number; pro: WProspect } | { skip: SkipReason } {
    const key = s(get("Prospect key"));
    const accKey = s(get("Account key"));
    let rowAcc = accKey ? accountByKey.get(accKey) : undefined;
    if (!rowAcc && s(get("Company"))) {
      const [found] = db.matchAccount({ Company: s(get("Company")), Country: s(get("Country")), Website: "", _email: "" });
      if (found !== null) rowAcc = db.acc(found);
    }
    let p = key ? prospectByKey.get(key) : undefined;
    let fallback = false;
    if (!p) {
      if (!rowAcc) return { skip: "unknown_account" };
      const name = s(get("Full name"));
      const li = liKey(get("LinkedIn"));
      const email = s(get("Email")).toLowerCase();
      const found = name || li || email.includes("@") ? db.findProspect(rowAcc.id, name, li, email) : null;
      if (!found) return { skip: "missing_person" };
      if (found.p) {
        p = found.p;
        fallback = true;
      } else {
        p = db.createProspect(rowAcc.id);
        if (found.sameName) db.addReview("Prospect", found.sameName, p, SAME_NAME_WHY);
      }
      if (key) prospectByKey.set(key, p);
    }
    if (rowAcc && rowAcc.id !== p.acc) return { skip: "account_mismatch" };
    if (!p.newThisRun) db.report.proMatch++;
    for (const col of PRO_COLS) if (!PROSPECT_IGNORED.has(col)) setField(p, "prospect", col, PROSPECT_FIELD_OF.get(col), get(col), fallback && PROSPECT_KEY_COLS.has(col));
    const st = s(get("Status"));
    if (Object.prototype.hasOwnProperty.call(STATUS_RANK, st) && rank(st) > rank(p.f.Status)) db.raiseStatus({ entity: "prospect", p }, st, src);
    lastTouch(p, "prospect", "last_touch", get("Last touch"));
    if (withTags) tags(p, "prospect", p.isNew ? undefined : prospectTags.get(p.ref), get(PROSPECT_TAGS_COL));
    db.indexPro(p);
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
