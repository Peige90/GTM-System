// Working state of the MergeEngine: a port of gtm_merge.py (PY) class DB,
// lines 472-856 — indexes, match_account, similar_accounts, find_or_create,
// add_hist/add_note/add_list, upsert_account, upsert_prospect, add_review,
// merge_accounts, merge_prospects and finalize — on an in-memory copy of a
// Snapshot. Records are kept as PY sees them: a dict of workbook column →
// value (null = PY None, "" = PY empty string), so every rule reads like the
// PY line it ports. What the app adds on top of PY (PLAN §3.4):
//   D1  History lines are field_conflict entries, deduplicated by
//       (record, field, incoming, source); the Data flag comes from them.
//   D2/D3 finalize defaults never touch a locked field.
//   D4  the account's own status is raised by imports (not the rolled-up one);
//       a locked own status records a conflict instead. Last touch is never set
//       from the clock.
//   D5  candidates of similar_accounts are visited by `seq`, not set order;
//       the full list is kept (`candidates`) for the oracle.
//   D8  review pairs are deduplicated by record id (resolved through merges of
//       this run), not by key text; "No" pairs of a merged record carry over.
//   D16 a merged prospect's LinkedIn/email become aliases of the kept one and
//       upsertProspect looks aliases up when no record uses the value.
// Locked fields (PLAN §3.4): general writes never change a locked field (even an
// empty one) and record a field_conflict when the source disagrees.
// Pure: no I/O, no clock.
import { ACC_COLS, ACCOUNT_FIELDS, PROSPECT_FIELDS } from "../fields";
import { sequenceRatio } from "../fuzzy";
import { accountKey, host, liKey, nameNorm, nameTokens, personNorm, prospectKey, rootDomain } from "../keys";
import { pyLen, pyStrip, s, todate } from "../normalize";
import { countryCode, countryFromDomain, countryNorm, region, segment, seniority } from "../rules";
import type { Snapshot } from "../snapshot";
import { DATA_FLAG_CONFLICT, STATUS_RANK, STATUSES, type Status } from "../vocab";

/** A PY cell value: null is None, "" the empty string. */
export type V = string | null;
export type Fields = Record<string, V>;

export type Conflict = { field: string; current: string; incoming: string; source: string };

export type WAccount = {
  /** PY internal id (`_new_id`); dict order of `accounts` is PY's order. */
  id: number;
  /** uuid of an existing record, `tmp:acc:<n>` of a new one. */
  ref: string;
  isNew: boolean;
  seq: number;
  /** Stored key at load (PY `_oldkey`); "" for a new record. */
  oldKey: string;
  /** PY columns. `Status` is PY's (rolled-up) status; `own` is the app's own_status. */
  f: Fields;
  own: Status;
  /** App-only fields (next_action_due). */
  app: Fields;
  locked: Set<string>;
  conflicts: Conflict[];
};

export type WProspect = {
  /** Stable number for this run (order of creation/load). */
  n: number;
  ref: string;
  isNew: boolean;
  seq: number;
  oldKey: string;
  /** Account id (PY `_acc`). */
  acc: number;
  f: Fields;
  app: Fields;
  locked: Set<string>;
  conflicts: Conflict[];
  /** PY `_new_this_run`. */
  newThisRun: boolean;
};

export type Report = { rows: number; accMatch: number; accNew: number; proNew: number; proMatch: number; review: number; skipped: number };

export type NewReview =
  | { kind: "Account"; a: number; b: number; why: string; descA: string; descB: string }
  | { kind: "Prospect"; a: WProspect; b: WProspect; why: string; descA: string; descB: string };

export type MergeLog =
  | { entity: "account"; keep: number; drop: number; dropRef: string; dropIsNew: boolean; dropOldKey: string; dropKeyAtMerge: string; dropLabel: string; reason: MergeReason; reviewId: string | null }
  | { entity: "prospect"; keep: WProspect; drop: WProspect; dropRef: string; dropIsNew: boolean; dropOldKey: string; dropKeyAtMerge: string; dropLabel: string; reason: MergeReason; reviewId: string | null };
export type MergeReason = "review" | "auto_key" | "edit_collision";

export type ConflictEvent = { entity: "account"; acc: number; c: Conflict } | { entity: "prospect"; pro: WProspect; c: Conflict };

/** PY HIST_FIELDS_A (393). */
export const HIST_FIELDS_A = ["Country", "Industry", "Size band", "Account type", "Website", "Employees (raw)"] as const;
const HIST_A = new Set<string>(HIST_FIELDS_A);
/** PY GENERIC (527). */
export const GENERIC: ReadonlySet<string> = new Set([
  "bank", "global", "digital", "international", "asia", "first", "national", "central", "united", "new", "open", "data", "cloud",
  "smart", "tech", "money", "capital", "link", "one", "pay", "solutions", "services", "consulting", "partners", "energy", "green",
  "my", "go", "we", "next", "alpha", "reach", "square", "beam", "ledger", "liberty", "instant", "independent", "atlas", "origin", "crypto", "micro", "super", "ignition",
]);
/** PY upsert_account field loop (604-605). */
const UPSERT_ACC_FIELDS = [
  "Website", "LinkedIn (company)", "Country", "City", "Industry", "Sub-segment", "Size band", "Employees (raw)", "Revenue (raw)",
  "Account type", "Business line", "Priority / Tier", "Fit score (1-5)", "Next action", "Why now / Signal", "Outreach angle",
] as const;
/** PY upsert_prospect field loop (647). */
const UPSERT_PRO_FIELDS = ["Full name", "Title", "Email", "Phone", "LinkedIn", "Buying role", "Next action"] as const;
const PRO_HIST = new Set(["Title", "Email", "LinkedIn", "Phone"]);

export const KEY_ALIAS_COL = "Key phụ (đã gộp)";
export const TAGS_COL = "Campaign / List";
export const HISTORY_COL = "History (dữ liệu khác nhau)";
export const MERGE_AUTO_WHY = "Tự gộp vì trùng key";
export const MERGE_REVIEW_WHY = "Bạn chọn gộp ở sheet Cần kiểm tra";
/** PY 638. */
export const SAME_NAME_WHY = "Cùng tên, cùng công ty nhưng LinkedIn/email khác";
/** D13 step 2 (app only; PY has no edit path). */
export const MERGE_EDIT_WHY = "Gộp khi sửa trùng key";
/** D16 (app only): a merged prospect's LinkedIn / email is another prospect's live value or alias, so it is not an alias of the kept one. */
export const D16_ALIAS_TAKEN_WHY = "LinkedIn/email của bản ghi đã gộp đang thuộc prospect khác";

/** Workbook column → app field id, for the columns the app stores. */
export const ACCOUNT_FIELD_OF: ReadonlyMap<string, string> = new Map(ACCOUNT_FIELDS.filter((x) => x.id !== "account_key").map((x) => [x.excel, x.id]));
export const PROSPECT_FIELD_OF: ReadonlyMap<string, string> = new Map(PROSPECT_FIELDS.filter((x) => x.id !== "prospect_key").map((x) => [x.excel, x.id]));
/** Account columns the working copy keeps (ACC_COLS order; computed `#` columns and History are not kept). */
export const ACCOUNT_COLS: readonly string[] = ACC_COLS.filter((c) => !c.startsWith("#") && c !== "Deal value USD" && c !== HISTORY_COL);
/** Prospect columns kept: the stored ones (the account copies are derived). */
export const PROSPECT_COLS: readonly string[] = ["Prospect key", ...PROSPECT_FIELDS.filter((x) => x.id !== "prospect_key").map((x) => x.excel)];

const rank = (v: V | undefined): number => (v != null && Object.prototype.hasOwnProperty.call(STATUS_RANK, v) ? STATUS_RANK[v as Status] : 0);
const INV_RANK: readonly Status[] = STATUSES;
/** Python truthiness of a cell value. */
const truthy = (v: V | undefined): v is string => v != null && v !== "";
/** f-string / str() of a value: None prints as "None". */
const pyStrV = (v: V | undefined): string => (v == null ? "None" : v);
const asStatus = (v: string): Status => (Object.prototype.hasOwnProperty.call(STATUS_RANK, v) ? (v as Status) : "Target");

/** PY add_list (594) on a "; "-joined text. */
export function addListText(cur: V | undefined, val: string, sep = "; "): string | null {
  const v = s(val);
  if (!v) return null;
  const items = s(cur).split(sep.trim()).map((x) => x.trim()).filter((x) => x);
  return items.includes(v) ? null : [...items, v].join(sep);
}

/** Splits a stored list text the way migration does (`;`, trimmed, no empties). */
export const splitList = (t: V | undefined): string[] => s(t).split(";").map((x) => x.trim()).filter((x) => x);

/** Per-run cache of a pure key function (reindex runs after every merge, PY 751/773). */
function memo<T>(fn: (v: V | undefined) => T): (v: V | undefined) => T {
  const cache = new Map<string | null, T>();
  return (v) => {
    const k = v ?? null;
    if (cache.has(k)) return cache.get(k)!;
    const r = fn(v);
    cache.set(k, r);
    return r;
  };
}

export type DbOptions = {
  /** D5: also keep the full similar_accounts candidate list (oracle). */
  keepCandidates?: boolean;
  /**
   * Parity only: PY's behaviour where the app deviates by a user decision
   * (26/12): no D18 (row notes kept on the account when no prospect is created)
   * and no D19 (vice president → VP). parity:* runs both ways and counts the difference.
   */
  pyCompat?: boolean;
};

export class MergeDb {
  accounts = new Map<number, WAccount>();
  prospects: WProspect[] = [];
  n = 0;
  private pn = 0;
  private tmpAcc = 0;
  private tmpPro = 0;
  private nextSeq: number;
  private nextProSeq: number;
  touched = new Set<number>();
  report: Report = { rows: 0, accMatch: 0, accNew: 0, proNew: 0, proMatch: 0, review: 0, skipped: 0 };
  reviews: NewReview[] = [];
  merges: MergeLog[] = [];
  conflictEvents: ConflictEvent[] = [];
  /** D5 oracle: every similar_accounts call with its full candidate list. */
  candidates: { acc: number; list: [number, string][] }[] = [];
  /** Existing reviews (pending / No) as unordered pairs of refs, for D8 dedup. */
  readonly existingPairs: Set<string>;
  /** D16 aliases: `li:<slug>` / `email:<addr>` → prospect. */
  private proAlias = new Map<string, WProspect>();
  /**
   * finalize merges without rebuilding the indexes after each merge (PY 751/773
   * reindex every time; nothing in finalize reads them, so they are rebuilt once
   * when finalize ends). Outside finalize every merge reindexes, as PY does.
   */
  private deferReindex = false;
  private indexStale = false;
  /** D18 notes kept on an account (row → account notes line), for parity's D18 count. */
  d18Notes: { acc: number; line: string }[] = [];
  get pyCompat(): boolean {
    return this.opts.pyCompat === true;
  }
  private readonly k = {
    host: memo(host),
    root: memo(rootDomain),
    norm: memo(nameNorm),
    toks: memo(nameTokens),
    cc: memo(countryCode),
    li: memo(liKey),
    person: memo(personNorm),
    accKey: new Map<string, string>(),
  };
  /** PY account_key (244), cached by the three columns it reads. */
  private accountKeyOf(f: Fields): string {
    const id = `${f.Website ?? "\u0001"}\u0000${f.Company ?? "\u0001"}\u0000${f.Country ?? "\u0001"}`;
    let key = this.k.accKey.get(id);
    if (key === undefined) {
      key = accountKey(f);
      this.k.accKey.set(id, key);
    }
    return key;
  }

  idxDom = new Map<string, number>();
  idxName = new Map<string, number[]>();
  idxTok = new Map<string, Set<number>>();
  idxRoot = new Map<string, Set<number>>();
  idxAlias = new Map<string, number>();
  idxLi = new Map<string, WProspect>();
  idxEmail = new Map<string, WProspect>();
  idxPname = new Map<string, WProspect>();

  constructor(
    readonly snapshot: Snapshot,
    private readonly opts: DbOptions = {},
  ) {
    const aliasesOf = new Map<string, string[]>();
    for (const al of snapshot.accountAliases) aliasesOf.set(al.accountId, [...(aliasesOf.get(al.accountId) ?? []), al.aliasKey]);
    const conflictsOf = new Map<string, Conflict[]>();
    for (const c of snapshot.conflicts) {
      const k = `${c.accountId}|${c.prospectId ?? ""}`;
      conflictsOf.set(k, [...(conflictsOf.get(k) ?? []), { field: c.field, current: "", incoming: c.incoming, source: c.source }]);
    }
    const idOfRef = new Map<string, number>();
    let maxSeq = 0;
    for (const a of snapshot.accounts) {
      const id = this.newId();
      idOfRef.set(a.id, id);
      maxSeq = Math.max(maxSeq, a.seq);
      const f: Fields = {};
      for (const col of ACCOUNT_COLS) f[col] = null;
      for (const [col, fid] of ACCOUNT_FIELD_OF) if (fid !== "sources" && fid !== "data_flags") f[col] = (a.fields as Record<string, V | undefined>)[fid] ?? null;
      // PY's Status column as loaded is the stored rollup (finalize raises it again from the prospects, PY 812).
      f.Status = a.status;
      f["Account key"] = a.key;
      f[KEY_ALIAS_COL] = (aliasesOf.get(a.id) ?? []).join("; ") || null;
      f[TAGS_COL] = a.tags.join("; ") || null;
      f.Sources = a.sources.join("; ");
      f["Data flag"] = a.dataFlags.join("; ");
      this.accounts.set(id, {
        id,
        ref: a.id,
        isNew: false,
        seq: a.seq,
        oldKey: a.key,
        f,
        own: a.ownStatus,
        app: { next_action_due: (a.fields as Record<string, V | undefined>).next_action_due ?? null },
        locked: new Set(a.lockedFields),
        conflicts: conflictsOf.get(`${a.id}|`) ?? [],
      });
    }
    this.nextSeq = maxSeq + 1;
    let maxProSeq = 0;
    for (const p of snapshot.prospects) {
      const acc = idOfRef.get(p.accountId);
      if (acc === undefined) throw new Error("snapshot prospect points at a missing account");
      maxProSeq = Math.max(maxProSeq, p.seq);
      const f: Fields = {};
      for (const col of PROSPECT_COLS) f[col] = null;
      for (const [col, fid] of PROSPECT_FIELD_OF) if (fid !== "sources" && fid !== "data_flags") f[col] = (p.fields as Record<string, V | undefined>)[fid] ?? null;
      f.Status = p.status;
      f["Prospect key"] = p.key;
      f.Sources = p.sources.join("; ");
      f["Data flag"] = p.dataFlags.join("; ");
      this.prospects.push({
        n: ++this.pn,
        ref: p.id,
        isNew: false,
        seq: p.seq,
        oldKey: p.key,
        acc,
        f,
        app: { next_action_due: (p.fields as Record<string, V | undefined>).next_action_due ?? null },
        locked: new Set(p.lockedFields),
        conflicts: conflictsOf.get(`${p.accountId}|${p.id}`) ?? [],
        newThisRun: false,
      });
    }
    this.nextProSeq = maxProSeq + 1;
    const byRef = new Map(this.prospects.map((p) => [p.ref, p]));
    for (const al of snapshot.prospectAliases) {
      const p = byRef.get(al.prospectId);
      if (p && !this.proAlias.has(`${al.kind}:${al.value}`)) this.proAlias.set(`${al.kind}:${al.value}`, p);
    }
    this.existingPairs = new Set(
      snapshot.reviews.filter((r) => (r.decision === "pending" || r.decision === "no") && r.aId && r.bId).map((r) => pairKey(r.entity, r.aId!, r.bId!)),
    );
    this.reindex();
  }

  private newId(): number {
    return ++this.n;
  }

  // ---------------------------------------------------------------- indexes (PY 476-503)
  reindex(): void {
    this.idxDom = new Map();
    this.idxName = new Map();
    this.idxTok = new Map();
    this.idxRoot = new Map();
    this.idxAlias = new Map();
    for (const a of this.accounts.values()) this.indexAcc(a);
    this.idxLi = new Map();
    this.idxEmail = new Map();
    this.idxPname = new Map();
    for (const p of this.prospects) this.indexPro(p);
  }

  indexAcc(a: WAccount): void {
    const d = this.k.host(a.f.Website);
    if (d && !this.idxDom.has(d)) this.idxDom.set(d, a.id);
    const r = this.k.root(a.f.Website);
    if (r) setAdd(this.idxRoot, r, a.id);
    const nn = this.k.norm(a.f.Company);
    if (nn) {
      const list = this.idxName.get(nn) ?? [];
      if (!list.includes(a.id)) list.push(a.id);
      this.idxName.set(nn, list);
    }
    const toks = this.k.toks(a.f.Company);
    if (toks.length) setAdd(this.idxTok, toks[0]!, a.id);
    for (const raw of s(a.f[KEY_ALIAS_COL]).split(";")) {
      const al = raw.trim();
      if (!al) continue;
      if (al.includes("|")) this.idxAlias.set(al, a.id);
      else if (!this.idxDom.has(al)) this.idxDom.set(al, a.id);
    }
  }

  indexPro(p: WProspect): void {
    const li = this.k.li(p.f.LinkedIn);
    if (li && !this.idxLi.has(li)) this.idxLi.set(li, p);
    const e = s(p.f.Email).toLowerCase();
    if (e.includes("@") && !this.idxEmail.has(e)) this.idxEmail.set(e, p);
    const pn = this.k.person(p.f["Full name"]);
    const k = `${p.acc}\u0000${pn}`;
    if (pn && !this.idxPname.has(k)) this.idxPname.set(k, p);
  }

  acc(id: number): WAccount {
    const a = this.accounts.get(id);
    if (!a) throw new Error("unknown account id");
    return a;
  }

  // ---------------------------------------------------------------- matching (PY 506-580)
  /** PY match_account (506). `rec` holds Website, _email, Company, Country. */
  matchAccount(rec: Fields): [number, string] | [null, null] {
    const d = host(rec.Website) || host(rec._email);
    if (d && this.idxDom.has(d)) return [this.idxDom.get(d)!, "domain"];
    if (d && d.startsWith("mail.") && this.idxDom.has(d.slice(5))) return [this.idxDom.get(d.slice(5))!, "domain"];
    const nn = nameNorm(rec.Company);
    const cands = nn ? (this.idxName.get(nn) ?? []) : [];
    const cc = countryCode(rec.Country);
    const keys = [`${nn}|${cc || "?"}`, ...(cc ? [] : [...this.idxAlias.keys()].filter((k) => k.startsWith(`${nn}|`)))];
    for (const al of keys) {
      if (nn && this.idxAlias.has(al) && this.accounts.has(this.idxAlias.get(al)!)) return [this.idxAlias.get(al)!, "key phụ"];
    }
    let best: number | null = null;
    for (const iid of cands) {
      const a = this.acc(iid);
      const ad = host(a.f.Website);
      if (d && ad && rootDomain(ad) !== rootDomain(d)) continue; // same name, different domain = different company
      const ac = countryCode(a.f.Country);
      if (!cc || !ac || ac === cc) {
        if (best === null || (ac === cc && cc)) best = iid;
      }
    }
    if (best !== null) return [best, "tên + country"];
    return [null, null];
  }

  /**
   * Every account that matchAccount's name + country step could pick for `rec`
   * (same normalised name, compatible country, no conflicting domain), in index
   * order. PY keeps the last one; D9 uses the count to refuse a silent guess (G4).
   */
  nameCountryCandidates(rec: Fields): number[] {
    const d = host(rec.Website) || host(rec._email);
    const nn = nameNorm(rec.Company);
    const cc = countryCode(rec.Country);
    const out: number[] = [];
    for (const iid of nn ? (this.idxName.get(nn) ?? []) : []) {
      const a = this.acc(iid);
      const ad = host(a.f.Website);
      if (d && ad && rootDomain(ad) !== rootDomain(d)) continue;
      const ac = countryCode(a.f.Country);
      if (!cc || !ac || ac === cc) out.push(iid);
    }
    return out;
  }

  /** PY similar_accounts (531) without the `[:limit]` cut; candidates visited by seq (D5). */
  similarAccountsAll(iid: number): [number, string][] {
    const a = this.acc(iid);
    const toks = nameTokens(a.f.Company);
    const nn = toks.join("");
    if (pyLen(nn) < 3) {
      if (this.opts.keepCandidates) this.candidates.push({ acc: iid, list: [] });
      return [];
    }
    const cands = new Set<number>();
    for (const t of toks.slice(0, 1)) for (const j of this.idxTok.get(t) ?? []) cands.add(j);
    for (const j of this.idxName.get(nn) ?? []) cands.add(j);
    const ra = rootDomain(a.f.Website);
    if (ra) for (const j of this.idxRoot.get(ra) ?? []) cands.add(j);
    const ca = countryCode(a.f.Country);
    const out: [number, string][] = [];
    const ordered = [...cands].filter((j) => this.accounts.has(j)).sort((x, y) => this.acc(x).seq - this.acc(y).seq || x - y);
    for (const j of ordered) {
      if (j === iid) continue;
      const b = this.acc(j);
      const bt = this.k.toks(b.f.Company);
      const bn = bt.join("");
      if (!bn) continue;
      const ha = this.k.host(a.f.Website);
      const hb = this.k.host(b.f.Website);
      const rb = this.k.root(b.f.Website);
      const cb = this.k.cc(b.f.Country);
      const sameC = !ca || !cb || ca === cb;
      let why = "";
      if (ra && rb && ra === rb && ha !== hb) why = `Cùng domain gốc ${ra} (có thể là công ty con)`;
      else if (bn === nn) {
        if (!sameC) why = `Cùng tên, khác country (${truthy(a.f.Country) ? a.f.Country : "?"} / ${truthy(b.f.Country) ? b.f.Country : "?"})`;
        else if (ra && rb && ra !== rb) why = `Cùng tên, khác website (${ra} / ${rb})`;
      } else if (sameC) {
        const [short, long] = nn.length <= bn.length ? [toks, bt] : [bt, toks];
        const sj = short.join("");
        if (short.every((t, i) => long[i] === t) && long.length >= short.length && (short.length >= 2 || (sj.length >= 5 && !GENERIC.has(sj)))) {
          why = "Tên này là phần đầu của tên kia";
        } else if (Math.min(nn.length, bn.length) >= 6 && sequenceRatio(nn, bn) >= 0.9) {
          why = "Tên gần giống (có thể sai chính tả)";
        }
      }
      if (why) out.push([j, why]);
    }
    if (this.opts.keepCandidates) this.candidates.push({ acc: iid, list: out });
    return out;
  }

  /** PY find_or_create (568). */
  findOrCreate(rec: Fields, countReport: boolean): [number, boolean] {
    const [found] = this.matchAccount(rec);
    if (found !== null) {
      if (countReport) this.report.accMatch++;
      return [found, false];
    }
    const a = this.createAccount(s(rec.Company));
    if (countReport) this.report.accNew++;
    return [a.id, true];
  }

  /** PY find_or_create's new record (572-579): empty columns, Status Target, indexed. */
  createAccount(company: string): WAccount {
    const id = this.newId();
    const f: Fields = {};
    for (const col of ACCOUNT_COLS) f[col] = "";
    f.Company = company;
    f.Status = "Target";
    const a: WAccount = {
      id,
      ref: `tmp:acc:${++this.tmpAcc}`,
      isNew: true,
      seq: this.nextSeq++,
      oldKey: "",
      f,
      own: "Target",
      app: { next_action_due: null },
      locked: new Set(),
      conflicts: [],
    };
    this.accounts.set(id, a);
    this.indexAcc(a);
    return a;
  }

  // ---------------------------------------------------------------- writes (PY 583-598)
  /** PY add_hist (583) as a field_conflict (D1): an identical (field, incoming, source) is not recorded twice. */
  addConflict(target: { entity: "account"; a: WAccount } | { entity: "prospect"; p: WProspect }, field: string, current: V | undefined, incoming: V | undefined, source: string): void {
    const rec = target.entity === "account" ? target.a : target.p;
    const c: Conflict = { field, current: pyStrV(current), incoming: pyStrV(incoming), source };
    if (rec.conflicts.some((x) => x.field === c.field && x.incoming === c.incoming && x.source === c.source)) return;
    rec.conflicts.push(c);
    this.conflictEvents.push(target.entity === "account" ? { entity: "account", acc: target.a.id, c } : { entity: "prospect", pro: target.p, c });
  }

  /** PY add_note (588); a locked Notes field records a conflict instead. */
  addNote(target: { entity: "account"; a: WAccount } | { entity: "prospect"; p: WProspect }, src: string, text: V | undefined): void {
    const t = s(text);
    if (!t) return;
    const rec = target.entity === "account" ? target.a : target.p;
    const line = `[${src}] ${t}`;
    const cur = rec.f.Notes ?? "";
    if (cur.includes(line)) return;
    if (rec.locked.has("notes")) return this.addConflict(target, "Notes", rec.f.Notes, line, src);
    rec.f.Notes = pyStrip(`${cur}\n${line}`);
  }

  /** PY add_list (594) on a lockable text column (Owner / PIC, Channel): locked → conflict. */
  addListField(target: { entity: "account"; a: WAccount } | { entity: "prospect"; p: WProspect }, col: string, fid: string | null, val: V | undefined, src: string): void {
    const rec = target.entity === "account" ? target.a : target.p;
    const next = addListText(rec.f[col], val ?? "");
    if (next === null) return;
    if (fid && rec.locked.has(fid)) return this.addConflict(target, col, rec.f[col], s(val), src);
    rec.f[col] = next;
  }

  // ---------------------------------------------------------------- upserts (PY 600-672)
  /** PY upsert_account (600). */
  upsertAccount(rec: Fields, src: string): number {
    const [iid, isNew] = this.findOrCreate(rec, true);
    const a = this.acc(iid);
    const t = { entity: "account" as const, a };
    this.touched.add(iid);
    for (const fld of UPSERT_ACC_FIELDS) {
      let val = s(rec[fld]);
      if (fld === "Website") val = rootDomain(val) || val;
      if (!val) continue;
      const cur = s(a.f[fld]);
      const locked = a.locked.has(ACCOUNT_FIELD_OF.get(fld)!);
      if (!cur) {
        if (locked) {
          this.addConflict(t, fld, a.f[fld], val, src);
          continue;
        }
        a.f[fld] = val;
        if (fld === "Website") this.indexAcc(a);
      } else if (cur.toLowerCase() !== val.toLowerCase()) {
        if (locked) this.addConflict(t, fld, cur, val, src);
        else if (HIST_A.has(fld)) this.addConflict(t, fld, cur, val, src);
        else if (fld === "Why now / Signal" || fld === "Outreach angle" || fld === "Next action") this.addNote(t, src, `${fld}: ${val}`);
      }
    }
    const st = truthy(rec.Status) ? rec.Status : "Target";
    this.raiseStatus(t, st, src);
    this.addListField(t, "Owner / PIC", "owner_pic", rec["Owner / PIC"], src);
    const sources = addListText(a.f.Sources, src);
    if (sources !== null) a.f.Sources = sources;
    this.addNote(t, src, rec.Notes);
    if (isNew) {
      for (const [j, why] of this.similarAccountsAll(iid).slice(0, 3)) this.addReview("Account", j, iid, why);
    }
    return iid;
  }

  /** PY 616-617 / 660-661: raise Status. Accounts raise their own status (D4); a locked status records a conflict. */
  raiseStatus(t: { entity: "account"; a: WAccount } | { entity: "prospect"; p: WProspect }, st: string, src: string): void {
    if (t.entity === "account") {
      const a = t.a;
      if (a.locked.has("own_status")) {
        if (rank(st) > rank(a.own)) this.addConflict(t, "Status", a.own, st, src);
        return;
      }
      if (rank(st) > rank(s(a.f.Status)) || !s(a.f.Status)) a.f.Status = st;
      if (rank(st) > rank(a.own)) a.own = asStatus(st);
      return;
    }
    const p = t.p;
    if (p.locked.has("status")) {
      if (rank(st) > rank(p.f.Status)) this.addConflict(t, "Status", p.f.Status, st, src);
      return;
    }
    if (rank(st) > rank(s(p.f.Status)) || !s(p.f.Status)) p.f.Status = st;
  }

  /** PY upsert_prospect (626); returns the prospect the row matched or created (null when the row has no person). */
  upsertProspect(iid: number, rec: Fields, src: string): WProspect | null {
    const name = s(rec["Full name"]);
    const li = liKey(rec.LinkedIn);
    const email = s(rec.Email).toLowerCase();
    if (!(name || li || email.includes("@"))) return null;
    const found = this.findProspect(iid, name, li, email);
    let p = found.p;
    if (found.sameName) {
      const newp = this.createProspect(iid);
      this.addReview("Prospect", found.sameName, newp, SAME_NAME_WHY);
      p = newp;
    }
    if (p === null) p = this.createProspect(iid);
    else if (!p.newThisRun) this.report.proMatch++;
    const t = { entity: "prospect" as const, p };
    for (const fld of UPSERT_PRO_FIELDS) {
      let val = s(rec[fld]);
      if (fld === "Email") val = val.toLowerCase();
      if (!val) continue;
      const cur = s(p.f[fld]);
      const locked = p.locked.has(PROSPECT_FIELD_OF.get(fld)!);
      if (!cur) {
        if (locked) this.addConflict(t, fld, p.f[fld], val, src);
        else p.f[fld] = val;
      } else if (cur.toLowerCase() !== val.toLowerCase()) {
        if (fld === "LinkedIn" && liKey(cur) === liKey(val)) continue;
        if (locked || PRO_HIST.has(fld)) this.addConflict(t, fld, cur, val, src);
      }
    }
    if (p.acc !== iid) this.addConflict(t, "Company", this.acc(p.acc).f.Company, this.acc(iid).f.Company, src);
    const st = truthy(rec.Status) ? rec.Status : "Target";
    this.raiseStatus(t, st, src);
    this.addListField(t, "Owner / PIC", "owner_pic", rec["Owner / PIC"], src);
    const sources = addListText(p.f.Sources, src);
    if (sources !== null) p.f.Sources = sources;
    this.addNote(t, src, rec._pnotes);
    this.indexPro(p);
    return p;
  }

  /**
   * The lookup of PY upsert_prospect (626-640): LinkedIn slug, then email (both
   * also through D16 aliases), then the same name on the account. `sameName`: a
   * same-named prospect of the account whose LinkedIn / email differ — PY then
   * creates a new prospect and a review (the caller does).
   */
  findProspect(iid: number, name: string, li: string, email: string): { p: WProspect | null; sameName: WProspect | null } {
    let p: WProspect | null = null;
    if (li) p = this.idxLi.get(li) ?? this.proAlias.get(`li:${li}`) ?? null;
    if (p === null && email.includes("@")) p = this.idxEmail.get(email) ?? this.proAlias.get(`email:${email}`) ?? null;
    if (p === null && name) {
      const q = this.idxPname.get(`${iid}\u0000${personNorm(name)}`);
      if (q !== undefined) {
        const qli = liKey(q.f.LinkedIn);
        const qe = s(q.f.Email).toLowerCase();
        if ((li && qli && li !== qli) || (email.includes("@") && qe.includes("@") && email !== qe)) return { p: null, sameName: q };
        p = q;
      }
    }
    return { p, sameName: null };
  }

  /** PY _create_prospect (667). */
  createProspect(iid: number): WProspect {
    const f: Fields = {};
    for (const col of PROSPECT_COLS) f[col] = "";
    f.Status = "Target";
    const p: WProspect = {
      n: ++this.pn,
      ref: `tmp:pro:${++this.tmpPro}`,
      isNew: true,
      seq: this.nextProSeq++,
      oldKey: "",
      acc: iid,
      f,
      app: { next_action_due: null },
      locked: new Set(),
      conflicts: [],
      newThisRun: true,
    };
    this.prospects.push(p);
    this.report.proNew++;
    return p;
  }

  // ---------------------------------------------------------------- reviews (PY 675-687)
  /** PY add_review (675): the label is taken now, the keys after finalize. */
  addReview(kind: "Account", a: number, b: number, why: string): void;
  addReview(kind: "Prospect", a: WProspect, b: WProspect, why: string): void;
  addReview(kind: "Account" | "Prospect", a: number | WProspect, b: number | WProspect, why: string): void {
    if (kind === "Account") {
      const desc = (x: WAccount) =>
        `${pyStrV(x.f.Company)} · ${truthy(x.f.Country) ? x.f.Country : "?"} · ${truthy(x.f.Website) ? x.f.Website : "no web"} · ${pyStrV(x.f.Status)}`;
      this.reviews.push({ kind, a: a as number, b: b as number, why, descA: desc(this.acc(a as number)), descB: desc(this.acc(b as number)) });
    } else {
      this.reviews.push({ kind, a: a as WProspect, b: b as WProspect, why, ...this.prospectDescs(a as WProspect, b as WProspect) });
    }
    this.report.review++;
  }

  private prospectDescs(a: WProspect, b: WProspect): { descA: string; descB: string } {
    const desc = (x: WProspect) => `${pyStrV(x.f["Full name"])} · ${pyStrV(this.acc(x.acc).f.Company)} · ${truthy(x.f.LinkedIn) ? x.f.LinkedIn : truthy(x.f.Email) ? x.f.Email : "-"}`;
    return { descA: desc(a), descB: desc(b) };
  }

  /** A review only the app raises (D16): not counted in PY's "Cặp cần kiểm tra". */
  private pushReview(r: NewReview): void {
    this.reviews.push(r);
  }

  // ---------------------------------------------------------------- merges (PY 714-773)
  /** PY merge_accounts (714): B (ib) into A (ia). */
  mergeAccounts(ia: number, ib: number, why: string, reason: MergeReason, reviewId: string | null = null): void {
    const A = this.acc(ia);
    const B = this.acc(ib);
    this.merges.push({
      entity: "account",
      keep: ia,
      drop: ib,
      dropRef: B.ref,
      dropIsNew: B.isNew,
      dropOldKey: B.oldKey,
      dropKeyAtMerge: accountKey(B.f),
      dropLabel: pyStrV(B.f.Company),
      reason,
      reviewId,
    });
    this.accounts.delete(ib);
    const src = `Gộp từ "${pyStrV(B.f.Company)}"`;
    const tA = { entity: "account" as const, a: A };
    for (const k of ACCOUNT_COLS) {
      if (k === KEY_ALIAS_COL || k === "Account key") continue;
      const v = B.f[k];
      const v2 = s(v);
      const fid = ACCOUNT_FIELD_OF.get(k) ?? null;
      const lockedA = fid !== null && A.locked.has(fid);
      const lockedB = fid !== null && B.locked.has(fid);
      if (!v2) continue;
      const cur = s(A.f[k]);
      if (k === "Notes") {
        if (lockedA) {
          if (v2.split("\n").some((line) => !cur.includes(line))) this.addConflict(tA, k, A.f[k], v2, src);
          continue;
        }
        let acc = cur;
        for (const line of v2.split("\n")) if (!acc.includes(line)) acc = pyStrip(`${acc}\n${line}`);
        A.f[k] = acc;
      } else if (k === "Sources" || k === TAGS_COL || k === "Owner / PIC" || k === "Channel / Lead source") {
        for (const x of v2.split(";")) this.addListField(tA, k, fid === "sources" ? null : fid, x.trim(), src);
      } else if (k === "Status") {
        // PY's (rolled-up) status takes the max; the own status too, unless locked on A.
        if (!lockedA && rank(v2) > rank(cur)) A.f[k] = v2;
        if (lockedA) {
          if (lockedB && B.own !== A.own) this.addConflict(tA, k, A.own, B.own, src);
        } else if (STATUS_RANK[B.own] > STATUS_RANK[A.own]) A.own = B.own;
      } else if (k === "First touch") {
        if (lockedA) this.lockedMergeConflict(tA, k, A.f[k], v2, lockedB, src);
        else if (todate(v) && (!todate(A.f[k]) || todate(v)! < todate(A.f[k])!)) A.f[k] = todate(v);
      } else if (k === "Last touch") {
        if (lockedA) this.lockedMergeConflict(tA, k, A.f[k], v2, lockedB, src);
        else if (todate(v) && (!todate(A.f[k]) || todate(v)! > todate(A.f[k])!)) A.f[k] = todate(v);
      } else if (k === "Data flag") {
        if (!cur) A.f[k] = v;
      } else if (lockedA) {
        if (cur && cur.toLowerCase() !== v2.toLowerCase() && (HIST_A.has(k) || k === "Company")) this.addConflict(tA, k, cur, v2, src);
        else this.lockedMergeConflict(tA, k, A.f[k], v2, lockedB, src);
      } else if (!cur) {
        A.f[k] = v;
      } else if (cur.toLowerCase() !== v2.toLowerCase() && (HIST_A.has(k) || k === "Company")) {
        this.addConflict(tA, k, cur, v2, src);
      } else if (lockedB && cur.toLowerCase() !== v2.toLowerCase()) {
        this.addConflict(tA, k, cur, v2, src);
      }
    }
    for (const k of Object.keys(B.app)) {
      if (A.locked.has(k)) continue;
      if (!truthy(A.app[k]) && truthy(B.app[k])) A.app[k] = B.app[k]!;
    }
    for (const c of B.conflicts) {
      if (!A.conflicts.some((x) => x.field === c.field && x.incoming === c.incoming && x.source === c.source)) A.conflicts.push(c);
    }
    for (const fid of B.locked) A.locked.add(fid);
    this.addNote(tA, "Gộp", `${why}: đã gộp "${pyStrV(B.f.Company)}" (key cũ ${B.oldKey || "mới"}) vào account này.`);
    for (const raw of [accountKey(B.f), ...s(B.f[KEY_ALIAS_COL]).split(";")]) {
      const al = raw.trim();
      if (al && al !== accountKey(A.f)) {
        const next = addListText(A.f[KEY_ALIAS_COL], al);
        if (next !== null) A.f[KEY_ALIAS_COL] = next;
      }
    }
    for (const p of this.prospects) if (p.acc === ib) p.acc = ia;
    this.touched.delete(ib);
    this.touched.add(ia);
    this.reindexAfterMerge();
  }

  private reindexAfterMerge(): void {
    if (this.deferReindex) this.indexStale = true;
    else this.reindex();
  }

  /** A locked field of the kept record stays; B's own locked value that differs is a conflict (PLAN §3.4). */
  private lockedMergeConflict(t: { entity: "account"; a: WAccount } | { entity: "prospect"; p: WProspect }, k: string, cur: V | undefined, v2: string, lockedB: boolean, src: string): void {
    if (lockedB && s(cur).toLowerCase() !== v2.toLowerCase()) this.addConflict(t, k, cur, v2, src);
  }

  /** PY merge_prospects (753): pb into pa. */
  mergeProspects(pa: WProspect, pb: WProspect, why: string, reason: MergeReason, reviewId: string | null = null): void {
    this.merges.push({
      entity: "prospect",
      keep: pa,
      drop: pb,
      dropRef: pb.ref,
      dropIsNew: pb.isNew,
      dropOldKey: pb.oldKey,
      dropKeyAtMerge: prospectKey(pb.f, this.accounts.get(pb.acc)?.f["Account key"] ?? ""),
      dropLabel: pyStrV(pb.f["Full name"]),
      reason,
      reviewId,
    });
    const t = { entity: "prospect" as const, p: pa };
    for (const k of PROSPECT_COLS) {
      if (k === "Prospect key") continue;
      const v = pb.f[k];
      const v2 = s(v);
      if (!v2) continue;
      const fid = PROSPECT_FIELD_OF.get(k) ?? null;
      const lockedA = fid !== null && pa.locked.has(fid);
      const lockedB = fid !== null && pb.locked.has(fid);
      const cur = s(pa.f[k]);
      if (k === "Notes") {
        if (lockedA) {
          if (v2.split("\n").some((line) => !cur.includes(line))) this.addConflict(t, k, pa.f[k], v2, "Gộp");
          continue;
        }
        let acc = cur;
        for (const line of v2.split("\n")) if (!acc.includes(line)) acc = pyStrip(`${acc}\n${line}`);
        pa.f[k] = acc;
      } else if (k === "Sources" || k === "Owner / PIC" || k === "Channel") {
        for (const x of v2.split(";")) this.addListField(t, k, fid === "sources" ? null : fid, x.trim(), "Gộp");
      } else if (k === "Status") {
        if (lockedA) this.lockedMergeConflict(t, k, pa.f[k], v2, lockedB, "Gộp");
        else if (rank(v2) > rank(cur)) pa.f[k] = v2;
      } else if (k === "Data flag") {
        if (!cur) pa.f[k] = v;
      } else if (lockedA) {
        if (cur && cur.toLowerCase() !== v2.toLowerCase() && PRO_HIST.has(k)) this.addConflict(t, k, cur, v2, "Gộp");
        else this.lockedMergeConflict(t, k, pa.f[k], v2, lockedB, "Gộp");
      } else if (!cur) {
        pa.f[k] = v;
      } else if (cur.toLowerCase() !== v2.toLowerCase() && PRO_HIST.has(k)) {
        this.addConflict(t, k, cur, v2, "Gộp");
      } else if (lockedB && cur.toLowerCase() !== v2.toLowerCase()) {
        this.addConflict(t, k, cur, v2, "Gộp");
      }
    }
    for (const k of Object.keys(pb.app)) {
      if (pa.locked.has(k)) continue;
      if (!truthy(pa.app[k]) && truthy(pb.app[k])) pa.app[k] = pb.app[k]!;
    }
    for (const c of pb.conflicts) {
      if (!pa.conflicts.some((x) => x.field === c.field && x.incoming === c.incoming && x.source === c.source)) pa.conflicts.push(c);
    }
    for (const fid of pb.locked) pa.locked.add(fid);
    this.addNote(t, "Gộp", `${why}: đã gộp bản ghi "${pyStrV(pb.f["Full name"])}" (${truthy(pb.f.LinkedIn) ? pb.f.LinkedIn : truthy(pb.f.Email) ? pb.f.Email : "-"}).`);
    // D16: B's LinkedIn / email that differ from A become aliases of A.
    for (const [k, x] of this.proAlias) if (x === pb) this.proAlias.set(k, pa);
    const bli = liKey(pb.f.LinkedIn);
    if (bli && bli !== liKey(pa.f.LinkedIn)) this.addProspectAlias("li", bli, pa, pb);
    const be = s(pb.f.Email).toLowerCase();
    if (be.includes("@") && be !== s(pa.f.Email).toLowerCase()) this.addProspectAlias("email", be, pa, pb);
    this.prospects = this.prospects.filter((p) => p !== pb);
    this.reindexAfterMerge();
  }

  /**
   * D16 / PLAN §3.3: `value` (B's LinkedIn slug or email) becomes an alias of A,
   * unless another prospect C uses it as its live value, or C already owns it as
   * an alias: then C keeps it and the pair A–C goes to review instead. The review
   * is the app's (PY has no prospect aliases), so PY's review counter is not raised.
   */
  private addProspectAlias(kind: "li" | "email", value: string, pa: WProspect, pb: WProspect): void {
    const live = this.prospects.find((c) => c !== pa && c !== pb && (kind === "li" ? this.k.li(c.f.LinkedIn) === value : s(c.f.Email).toLowerCase() === value));
    const owner = live ?? this.proAlias.get(`${kind}:${value}`);
    if (owner === undefined) {
      this.proAlias.set(`${kind}:${value}`, pa);
      return;
    }
    if (owner === pa) return;
    this.pushReview({ kind: "Prospect", a: pa, b: owner, why: D16_ALIAS_TAKEN_WHY, ...this.prospectDescs(pa, owner) });
  }

  /** D16 aliases currently pointing at `p` (for the ChangeSet of new records). */
  prospectAliasesOf(p: WProspect): { kind: "li" | "email"; value: string }[] {
    const out: { kind: "li" | "email"; value: string }[] = [];
    for (const [k, x] of this.proAlias) {
      if (x !== p) continue;
      const i = k.indexOf(":");
      out.push({ kind: k.slice(0, i) as "li" | "email", value: k.slice(i + 1) });
    }
    return out;
  }

  // ---------------------------------------------------------------- finalize (PY 776-856)
  /**
   * PY finalize (776): returns [merged accounts, merged prospects]; the review list is resolved in `finalReviews`.
   * PY rescans every record after each merge (780-800) and merges the first clash in
   * dict order (the record holding a key first keeps it). A merge never changes the
   * kept record's key: a key reads Website, Company and Country (account) or
   * LinkedIn slug, email and name + account key (prospect), and a merge only fills
   * the kept record's EMPTY fields from a record with the same key, whose value maps
   * to the same key part. So the clashes are known up front: every later record of a
   * key merges into the first one, in record order — one pass instead of a rescan
   * per merge (G3 perf). The assumption is checked on every merge.
   */
  finalize(): [number, number] {
    this.deferReindex = true;
    try {
      const merged = this.mergeClashes(
        [...this.accounts.values()],
        (a) => this.accountKeyOf(a.f),
        (keep, drop) => this.mergeAccounts(keep.id, drop.id, MERGE_AUTO_WHY, "auto_key"),
      );
      for (const a of this.accounts.values()) a.f["Account key"] = this.accountKeyOf(a.f);
      const pmerged = this.mergeClashes(
        [...this.prospects],
        (p) => prospectKey(p.f, this.acc(p.acc).f["Account key"]!),
        (keep, drop) => this.mergeProspects(keep, drop, MERGE_AUTO_WHY, "auto_key"),
      );
      this.finalizeDefaults();
      return [merged, pmerged];
    } finally {
      this.deferReindex = false;
      if (this.indexStale) {
        this.indexStale = false;
        this.reindex();
      }
    }
  }

  /** The merge loop of finalize (PY 780-800) for one kind of record, in `records` order. */
  private mergeClashes<T>(records: readonly T[], keyOf: (r: T) => string, merge: (keep: T, drop: T) => void): number {
    const first = new Map<string, T>();
    const clashes: [T, T, string][] = [];
    for (const r of records) {
      const k = keyOf(r);
      const holder = first.get(k);
      if (holder === undefined) first.set(k, r);
      else clashes.push([holder, r, k]);
    }
    for (const [keep, drop, k] of clashes) {
      merge(keep, drop);
      if (keyOf(keep) !== k) throw new Error("finalize: a merge changed the key of the record kept");
    }
    return clashes.length;
  }

  /** PY finalize 805-833: derived values and flags, after the merge loops. */
  private finalizeDefaults(): void {
    const pstat = new Map<number, number>();
    for (const p of this.prospects) pstat.set(p.acc, Math.max(pstat.get(p.acc) ?? 0, rank(s(p.f.Status))));
    for (const [iid, a] of this.accounts) {
      const t = { entity: "account" as const, a };
      const set = (col: string, fid: string, v: V) => {
        if (!a.locked.has(fid)) a.f[col] = v;
      };
      if (!s(a.f.Country) && truthy(a.f.Website)) set("Country", "country", countryFromDomain(a.f.Website));
      if (s(a.f.Country)) set("Country", "country", countryNorm(a.f.Country) || a.f.Country);
      if (!s(a.f["Business line"])) set("Business line", "business_line", "GEM");
      if (!s(a.f["Account type"])) set("Account type", "account_type", "Direct client");
      if (!s(a.f.Status)) a.f.Status = "Target";
      if ((pstat.get(iid) ?? 0) > rank(a.f.Status)) a.f.Status = INV_RANK[pstat.get(iid)!]!;
      const seg = s(a.f.Segment);
      if (this.touched.has(iid) || !seg || seg.startsWith("Chưa phân loại") || seg.endsWith(" ?")) {
        if (!a.locked.has("segment")) a.f.Segment = segment({ ...a.f, "Account type": a.f["Account type"] ?? "" });
      }
      if (this.touched.has(iid) || !s(a.f.Region)) set("Region", "region", region(s(a.f.Country)));
      if (!s(a.f.Outcome)) set("Outcome", "outcome", a.f.Status !== "Target" ? "Open" : "Not started");
      else if (a.f.Outcome === "Not started" && a.f.Status !== "Target") set("Outcome", "outcome", "Open");
      this.flagConflicts(t.a);
    }
    for (const p of this.prospects) {
      const a = this.acc(p.acc);
      p.f["Prospect key"] = prospectKey(p.f, a.f["Account key"]!);
      if (!s(p.f.Seniority) && !p.locked.has("seniority")) p.f.Seniority = seniority(p.f.Title, { d19: !this.pyCompat });
      if (!s(p.f.Status)) p.f.Status = "Target";
      if (!s(p.f.Outcome) && !p.locked.has("outcome")) p.f.Outcome = p.f.Status !== "Target" ? "Open" : "Not started";
      this.flagConflicts(p);
    }
  }

  /** PY 820-821 / 830-831, derived from field_conflict entries (D1). */
  private flagConflicts(rec: WAccount | WProspect): void {
    if (rec.conflicts.length && !s(rec.f["Data flag"]).includes("Dữ liệu khác nhau")) {
      rec.f["Data flag"] = [s(rec.f["Data flag"]), DATA_FLAG_CONFLICT].filter((x) => x).join("; ");
    }
  }

  /**
   * PY 835-855: new review rows resolved to the records still present, without
   * self-pairs, deduplicated by unordered pair against the existing pending /
   * "No" reviews and earlier rows (D8: by record id, through this run's merges).
   */
  finalReviews(resolveAcc: (ref: string) => string, resolvePro: (ref: string) => string): NewReview[] {
    const seen = new Set<string>();
    for (const k of this.existingPairs) {
      const [entity, x, y] = k.split("\u0000") as ["account" | "prospect", string, string];
      const rx = entity === "account" ? resolveAcc(x) : resolvePro(x);
      const ry = entity === "account" ? resolveAcc(y) : resolvePro(y);
      seen.add(pairKey(entity, rx, ry));
    }
    const out: NewReview[] = [];
    for (const r of this.reviews) {
      let k: string;
      if (r.kind === "Account") {
        if (!this.accounts.has(r.a) || !this.accounts.has(r.b)) continue;
        const A = this.acc(r.a);
        const B = this.acc(r.b);
        if (A.f["Account key"] === B.f["Account key"]) continue;
        k = pairKey("account", A.ref, B.ref);
      } else {
        if (!this.prospects.includes(r.a) || !this.prospects.includes(r.b)) continue;
        if (r.a.f["Prospect key"] === r.b.f["Prospect key"]) continue;
        k = pairKey("prospect", r.a.ref, r.b.ref);
      }
      if (seen.has(k)) continue;
      seen.add(k);
      out.push(r);
    }
    return out;
  }
}

export function pairKey(entity: string, a: string, b: string): string {
  return a < b ? `${entity}\u0000${a}\u0000${b}` : `${entity}\u0000${b}\u0000${a}`;
}

function setAdd<K, T>(m: Map<K, Set<T>>, k: K, v: T): void {
  const set = m.get(k);
  if (set) set.add(v);
  else m.set(k, new Set([v]));
}

export { truthy, pyStrV, rank };
