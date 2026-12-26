// Port of gtm_merge.py (PY) ingest_file (877-954): every row of every table
// becomes an account record (and a prospect record when the row names a
// person) and goes through upsert_account / upsert_prospect. Rows without a
// company are skipped with a reason (D14), not turned into a review row. The
// source label is injected (PY builds it from the file name, the LLM guess
// and the file's mtime, 882-891: `pyInboxLabel` reproduces it for parity).
// D12: a mapped Last touch column raises the last touch (max rule) instead of
// landing in Notes as an unmapped column. D18: a row PY counts as a person
// (company LinkedIn) but that creates no prospect keeps its notes on the account.
// Pure: no I/O, no clock.
import { guessLlm, normHeader } from "../aliases";
import { rootDomain } from "../keys";
import { type Cell, pyRegex, pySlice, s, todate } from "../normalize";
import { countryNorm, industryNorm, sizeBand } from "../rules";
import { mapStatus } from "../status";
import type { Fields, MergeDb, WProspect } from "./db";

/** One table of a research file, as reader.ts yields it (PY read_table_rows tuple). */
export type EngineTable = {
  /** Sheet title; "" for CSV. */
  sheet: string;
  headers: readonly string[];
  /** Column index → canonical field (PY map_headers; `last_touch` with D12). */
  mapping: ReadonlyMap<number, string>;
  body: readonly (readonly Cell[])[];
};

export type RowOutcome = { row: number; acc: number | null; pro: WProspect | null; skipped: boolean; reason?: SkipReason };
/**
 * Why a row was not ingested (ChangeSet `skippedRows[].reason`): no company (D14);
 * D9 app export: a prospect whose account is unknown, one placed under another
 * account than its own, or a new prospect with no name / LinkedIn / email.
 */
export type SkipReason = "missing_company" | "unknown_account" | "account_mismatch" | "missing_person";

const UNMAPPED_SKIP = /^(#|no\.?|stt|unnamed.*|column\d*)$/;
const ESG_RE = pyRegex(String.raw`\besg\b`);
const ACCOUNT_TYPES = ["Direct client", "Partner (Consultancy/SI)", "Partner", "Advisor"];
const PERSON_FIELDS = ["full_name", "first_name", "last_name", "title", "email", "linkedin"];

/**
 * PY 882-891: `Inbox › <file> (<llm>, dd/mm/yyyy)`; the LLM comes from the file
 * name, else the most common LLM named in a `source` column. `mdate` is the
 * file's modification date as YYYY-MM-DD.
 */
export function pyInboxLabel(fileName: string, tables: readonly EngineTable[], mdate: string): string {
  let llm = guessLlm(fileName);
  if (!llm) {
    const counts = new Map<string, number>();
    for (const t of tables) {
      for (const row of t.body) {
        for (const [i, k] of t.mapping) {
          if (k !== "source" || i >= row.length) continue;
          const g = guessLlm(row[i]);
          if (g) counts.set(g, (counts.get(g) ?? 0) + 1);
        }
      }
    }
    // Counter.most_common(1): highest count, ties by first insertion.
    let best = "";
    let n = 0;
    for (const [k, c] of counts) if (c > n) [best, n] = [k, c];
    llm = best;
  }
  const [y, m, d] = mdate.split("-");
  const date = `${d}/${m}/${y}`;
  return `Inbox › ${fileName}` + (llm ? ` (${llm}, ${date})` : ` (${date})`);
}

/** PY 885-951 on the working db. Row numbers count every body row of every table, in order. */
export function ingestTables(db: MergeDb, tables: readonly EngineTable[], label: string): RowOutcome[] {
  const out: RowOutcome[] = [];
  let rowNo = 0;
  for (const { sheet, headers, mapping, body } of tables) {
    const src = label + (sheet && tables.length > 1 ? ` › ${sheet}` : "");
    const personCols = new Set([...mapping.values()].filter((k) => PERSON_FIELDS.includes(k)));
    for (const row of body) {
      const n = rowNo++;
      db.report.rows++;
      const v: Record<string, string> = {};
      const extra: string[] = [];
      headers.forEach((h, i) => {
        const val = i < row.length ? s(row[i]) : "";
        if (!val) return;
        const k = mapping.get(i);
        if (k) v[k] = val;
        else if (h && !UNMAPPED_SKIP.test(normHeader(h) || "#")) extra.push(`${h}: ${pySlice(val, 0, 300)}`);
      });
      const li = v.linkedin ?? "";
      if (li.toLowerCase().includes("/company/") || li.toLowerCase().includes("/school/")) {
        if (!("company_linkedin" in v)) v.company_linkedin = li;
        delete v.linkedin;
      }
      const full = v.full_name || [v.first_name, v.last_name].filter((x) => x).join(" ");
      let company = v.company ?? "";
      const email = v.email ?? "";
      if (!company) {
        const d = rootDomain(email) || rootDomain(v.website ?? null);
        if (d) company = d;
      }
      if (!company) {
        db.report.skipped++;
        out.push({ row: n, acc: null, pro: null, skipped: true });
        continue;
      }
      const indRaw = v.industry ?? "";
      const segRaw = v.segment ?? "";
      const status = mapStatus(v.status ?? null);
      const blRaw = v.business_line ?? "";
      const bl = ESG_RE.test(`${segRaw} ${blRaw}`.toLowerCase()) ? "ESG" : ["GEM", "ESG"].includes(blRaw.toUpperCase()) ? blRaw.toUpperCase() : "";
      const accountType = v.account_type ?? "";
      const acc: Fields = {
        Company: company,
        Website: v.website || (rootDomain(email) ? email : ""),
        _email: email,
        "LinkedIn (company)": v.company_linkedin ?? "",
        Country: countryNorm(v.country ?? null),
        City: v.city ?? "",
        Industry: indRaw || segRaw ? industryNorm(indRaw, segRaw) : "",
        "Sub-segment": pySlice([indRaw, segRaw].filter((x) => x).join(" / "), 0, 150),
        "Employees (raw)": v.employees ?? "",
        "Size band": sizeBand(v.employees ?? null),
        "Revenue (raw)": v.revenue ?? "",
        "Account type": ACCOUNT_TYPES.includes(accountType) ? accountType : "",
        "Business line": bl,
        "Priority / Tier": v.priority ?? "",
        "Fit score (1-5)": v.fit ?? "",
        "Why now / Signal": v.signal ?? "",
        "Outreach angle": v.angle ?? "",
        "Next action": v.next ?? "",
        "Owner / PIC": v.owner ?? "",
        Status: status || "Target",
      };
      // PY 937, operator precedence kept: full or li or (email and not person_cols <= {'email'}).
      const hasPerson = Boolean(full || li || (email && ![...personCols].every((c) => c === "email")));
      const notes = v.notes ?? "";
      if (v.account_type && !acc["Account type"]) extra.push(`Type: ${v.account_type}`);
      if (v.location && v.country) extra.push(`Location: ${v.location}`);
      let pnotes = "";
      if (hasPerson && personCols.size) {
        acc.Notes = "";
        pnotes = [notes, ...extra].filter((x) => x).join("; ");
      } else {
        acc.Notes = [notes, ...extra].filter((x) => x).join("; ");
      }
      const iid = db.upsertAccount(acc, src);
      let pro: WProspect | null = null;
      if (hasPerson && personCols.size) {
        pro = db.upsertProspect(
          iid,
          { "Full name": full, Title: v.title ?? "", Email: email, Phone: v.phone ?? "", LinkedIn: li, Status: status || "Target", "Owner / PIC": v.owner ?? "", _pnotes: pnotes },
          src,
        );
        // D18 (user decision 26/12): a company LinkedIn URL makes PY 937 count the row as a
        // person; when no prospect comes of it (no name, no /in/ slug, no email) PY drops the
        // row's Notes and unmapped columns. The app keeps them on the account, as PY does
        // for a row without a person.
        if (pro === null && pnotes && !db.pyCompat) {
          const a = db.acc(iid);
          const before = a.f.Notes;
          db.addNote({ entity: "account", a }, src, pnotes);
          if (a.f.Notes !== before) db.d18Notes.push({ acc: iid, line: `[${src}] ${s(pnotes)}` });
        }
      }
      if (v.last_touch !== undefined) applyLastTouch(db, iid, pro, v.last_touch, src);
      out.push({ row: n, acc: iid, pro, skipped: false });
    }
  }
  return out;
}

/** D12: Last touch from the file = max(current, file value); a locked field records a conflict instead. */
function applyLastTouch(db: MergeDb, iid: number, pro: WProspect | null, raw: string, src: string): void {
  const d = todate(raw);
  if (!d) return;
  const a = db.acc(iid);
  const cur = todate(a.f["Last touch"]);
  if (!cur || d > cur) {
    if (a.locked.has("own_last_touch")) db.addConflict({ entity: "account", a }, "Last touch", a.f["Last touch"], d, src);
    else a.f["Last touch"] = d;
  }
  if (pro) {
    const pc = todate(pro.f["Last touch"]);
    if (!pc || d > pc) {
      if (pro.locked.has("last_touch")) db.addConflict({ entity: "prospect", p: pro }, "Last touch", pro.f["Last touch"], d, src);
      else pro.f["Last touch"] = d;
    }
  }
}
