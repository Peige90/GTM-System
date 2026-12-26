// Inbox files for engine parity (P-2), built from the loaded state so the rows
// hit every branch of ingest_file / upsert_* / finalize against that state:
// domain and name matches, conflicts, prospect matches by LinkedIn / email /
// name, same-name reviews, similar names, subdomains that collide with an
// existing key in finalize (auto-merge), company from the email domain, rows
// without a company, ESG, status raises, owners, notes and unmapped columns.
// For the synthetic workbook the files go to an OS temp dir; for the real one
// (parity:real) they hold real values and go only to ~/gtm-oracle-real/tmp,
// deleted at the end of the run. Nothing here prints a value.
import ExcelJS from "exceljs";
import { createRng } from "../../../scripts/lib/synthetic/random";
import { type InitialDump, pyText } from "./dump";

export type InboxFile = { name: string; bytes: Uint8Array };

const MAIN_HEADERS = [
  "#", "Company", "Website", "Country", "Industry", "Segment", "Employees", "Business line", "Type", "Location",
  "Full name", "Title", "Email", "LinkedIn", "Phone", "Status", "Owner", "Why now", "Outreach angle", "Next action",
  "Notes", "Source", "Last touch", "Extra info",
] as const;
type Row = Partial<Record<(typeof MAIN_HEADERS)[number], string>>;

const clean = (v: string | null | undefined) => (v ?? "").replace(/[\t\r\n\u000b\u000c\u001c-\u001e\u0085\u2028\u2029"]/g, " ").trim();
const quote = (v: string) => `"${v.replace(/"/g, '""')}"`;

function tsv(headers: readonly string[], rows: Row[]): Uint8Array {
  const lines = [headers.map(quote).join("\t"), ...rows.map((r, i) => headers.map((h) => quote(h === "#" ? String(i + 1) : clean((r as Record<string, string>)[h]))).join("\t"))];
  return new TextEncoder().encode(lines.join("\n") + "\n");
}

const slugOf = (t: string) => t.toLowerCase().replace(/[^a-z0-9]+/g, "").slice(0, 12) || "x";

/** Deterministic rows against `d`; `tag` makes invented names unique per file. */
export function derivedRows(d: InitialDump, seed: number, tag: string): Row[] {
  const rng = createRng(seed);
  const A = d.accounts.map((a) => ({ id: a.id, company: pyText(a.cols.Company) ?? "", website: pyText(a.cols.Website) ?? "", country: pyText(a.cols.Country) ?? "", industry: pyText(a.cols.Industry) ?? "" }));
  const withWeb = A.filter((a) => a.website && a.company);
  const noWeb = A.filter((a) => !a.website && a.company);
  const P = d.prospects.map((p) => ({
    acc: p.acc,
    name: pyText(p.cols["Full name"]) ?? "",
    email: pyText(p.cols.Email) ?? "",
    li: pyText(p.cols.LinkedIn) ?? "",
    title: pyText(p.cols.Title) ?? "",
  }));
  const accById = new Map(A.map((a) => [a.id, a]));
  const pickN = <T>(xs: T[], n: number) => (xs.length ? Array.from({ length: n }, () => rng.pick(xs)) : []);
  const rows: Row[] = [];
  const statuses = ["contacted via LinkedIn", "Meeting booked", "Qualified - proposal sent", "", "replied"];
  // 1. existing account by website, other country / industry / size (Country, Industry, Size band conflicts), new person at the domain
  for (const a of pickN(withWeb, 25)) {
    const host = a.website.replace(/^https?:\/\//, "").replace(/^www\./, "").split("/")[0]!;
    rows.push({
      Company: a.company, Website: a.website, Country: rng.pick(["Singapore", "Australia", "Japan", ""]), Industry: rng.pick(["fintech", "logistics", ""]),
      Employees: rng.pick(["51-200", "1k+", "", "about 30"]), "Full name": `Synth Person ${tag}${rows.length}`, Title: rng.pick(["CTO", "Head of Data", "Engineer", ""]),
      Email: `synth.${tag}${rows.length}@${host}`, Status: rng.pick(statuses), Owner: rng.pick(["Owner A", "Owner B", ""]),
      "Why now": rng.pick(["Hiring engineers", ""]), "Next action": rng.pick(["Call next week", ""]), Notes: rng.pick(["Met at expo", ""]),
      "Extra info": rng.pick(["unmapped value", ""]),
    });
  }
  // 2. existing account by name + country (no website), conflicting account type text
  for (const a of pickN(noWeb, 20)) {
    rows.push({ Company: a.company, Country: a.country, Industry: rng.pick(["banking", "software", ""]), Type: rng.pick(["Partner", "Reseller", ""]), Location: rng.pick(["Hanoi", ""]), Status: rng.pick(statuses) });
  }
  // 3-4. existing prospects by LinkedIn / email, new title, status raise
  for (const p of pickN(P.filter((x) => x.li), 15)) {
    const a = accById.get(p.acc);
    if (!a) continue;
    rows.push({ Company: a.company, Website: a.website, Country: a.country, "Full name": p.name, LinkedIn: p.li, Title: `${p.title} (new)`, Phone: rng.pick(["+84 900 000 000", ""]), Status: rng.pick(statuses) });
  }
  for (const p of pickN(P.filter((x) => x.email.includes("@")), 15)) {
    const a = accById.get(p.acc);
    if (!a) continue;
    rows.push({ Company: a.company, Website: a.website, Country: a.country, "Full name": p.name, Email: p.email.toUpperCase(), Title: rng.pick([p.title, "Director"]), Owner: "Owner C" });
  }
  // 5. same name, same company, other email → new prospect + review
  for (const p of pickN(P.filter((x) => x.name && x.email.includes("@")), 10)) {
    const a = accById.get(p.acc);
    if (!a) continue;
    rows.push({ Company: a.company, Website: a.website, Country: a.country, "Full name": p.name, Email: `other.${tag}${rows.length}@example-synth.test` });
  }
  // 6. similar names: prefix / suffix of an existing company (review), same name other country
  for (const a of pickN(A.filter((x) => x.company.length > 4), 15)) {
    rows.push({ Company: `${a.company} ${rng.pick(["Labs", "Group", "Digital", "Ventures"])}`, Country: a.country });
    rows.push({ Company: a.company, Country: rng.pick(["Brazil", "Kenya", "Norway"]) });
  }
  // 7. subdomain of an existing website under a new name: root_domain() stores the root → key collision → auto-merge in finalize
  for (const a of pickN(withWeb, 12)) {
    const host = a.website.replace(/^https?:\/\//, "").replace(/^www\./, "").split("/")[0]!;
    rows.push({ Company: `Synth Sub ${tag}${rows.length}`, Website: `https://blog.${host}/x`, Country: a.country, "Full name": rng.pick([`Synth Kim ${tag}`, ""]) });
  }
  // 8-9. no company: from the email domain, else skipped
  for (let i = 0; i < 6; i++) rows.push({ "Full name": `Synth Nocomp ${tag}${i}`, Email: `n${i}@nocomp-${tag}-${i % 3}.test`, Title: "Analyst" });
  for (let i = 0; i < 4; i++) rows.push({ "Full name": `Synth Free ${tag}${i}`, Email: `free${tag}${i}@gmail.com` });
  // 10. ESG, business line, company LinkedIn in the LinkedIn column
  for (let i = 0; i < 5; i++) {
    rows.push({ Company: `Synth Green ${tag} ${i}`, Segment: rng.pick(["ESG reporting", "esg", "carbon"]), "Business line": rng.pick(["gem", "ESG", "other"]), LinkedIn: i % 2 ? `https://www.linkedin.com/company/synth-green-${tag}-${i}` : "" });
  }
  // 11. new companies twice in the file (second row matches the first, adds website / person)
  for (let i = 0; i < 6; i++) {
    const name = `Synth Twice ${tag} ${i}`;
    rows.push({ Company: name, Country: "Vietnam" });
    rows.push({ Company: name, Country: i % 2 ? "Vietnam" : "", Website: `twice-${slugOf(tag)}-${i}.test`, "Full name": `Twice Person ${i}`, LinkedIn: `https://www.linkedin.com/in/twice-${slugOf(tag)}-${i}` });
  }
  // dates for D12 (unmapped in PY → Notes; mapped by the app)
  for (const r of rows) if (rng.chance(0.15)) r["Last touch"] = rng.pick(["2026-01-15", "15/02/2026", "not a date"]);
  for (const r of rows) if (rng.chance(0.2)) r.Source = rng.pick(["ChatGPT", "Claude research", ""]);
  return rows;
}

export function mainFile(name: string, rows: Row[]): InboxFile {
  return { name, bytes: tsv(MAIN_HEADERS, rows) };
}

/** Company + Email only: person columns ⊆ {email}, so no prospect (PY 937 precedence). */
export function emailOnlyFile(name: string, rows: Row[]): InboxFile {
  const headers = ["Company", "Email", "Notes"] as const;
  return { name, bytes: tsv(headers, rows.slice(0, 20).map((r) => ({ Company: r.Company, Email: r.Email ?? `x@${slugOf(r.Company ?? "x")}.test`, Notes: r.Notes }))) };
}

/** Two sheets: the sheet name is appended to the source label (PY 894). */
export async function twoSheetFile(name: string, rows: Row[]): Promise<InboxFile> {
  const wb = new ExcelJS.Workbook();
  const half = Math.ceil(rows.length / 2);
  for (const [title, part] of [["Accounts A", rows.slice(0, half)], ["People B", rows.slice(half)]] as const) {
    const ws = wb.addWorksheet(title);
    ws.addRow(["Company", "Website", "Country", "Full name", "Email", "Status"]);
    for (const r of part) ws.addRow([clean(r.Company), clean(r.Website), clean(r.Country), clean(r["Full name"]), clean(r.Email), clean(r.Status)].map((v) => v || null));
  }
  return { name, bytes: new Uint8Array(await wb.xlsx.writeBuffer()) };
}

/** AC-2 shape: the whole loaded state as one research file (one row per prospect, else one per account). */
export function reimportFile(name: string, d: InitialDump): InboxFile {
  const headers = ["Company", "Website", "Country", "Industry", "Full name", "Title", "Email", "LinkedIn", "Phone", "Status", "Owner"] as const;
  const byAcc = new Map<number, InitialDump["prospects"]>();
  for (const p of d.prospects) byAcc.set(p.acc, [...(byAcc.get(p.acc) ?? []), p]);
  const rows: Record<string, string>[] = [];
  for (const a of d.accounts) {
    const base = { Company: pyText(a.cols.Company) ?? "", Website: pyText(a.cols.Website) ?? "", Country: pyText(a.cols.Country) ?? "", Industry: pyText(a.cols.Industry) ?? "", Status: pyText(a.cols.Status) ?? "" };
    const ps = byAcc.get(a.id) ?? [];
    if (!ps.length) rows.push(base);
    for (const p of ps) {
      rows.push({ ...base, "Full name": pyText(p.cols["Full name"]) ?? "", Title: pyText(p.cols.Title) ?? "", Email: pyText(p.cols.Email) ?? "", LinkedIn: pyText(p.cols.LinkedIn) ?? "", Phone: pyText(p.cols.Phone) ?? "", Status: pyText(p.cols.Status) ?? "", Owner: pyText(p.cols["Owner / PIC"]) ?? "" });
    }
  }
  return { name, bytes: tsv(headers, rows) };
}
