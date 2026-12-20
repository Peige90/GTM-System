// Synthetic 6-sheet workbook in the exact shape gtm_merge.py's DB.__init__ reads
// (PY 397-469): sheets Accounts, Prospects, Deals, "Cần kiểm tra", "Lịch sử gộp",
// Sources, header in row 1 (Sources: two titled blocks). Built only from the
// synthetic dataset; never reads real data.
//
// exceljs is used in non-streaming mode only (the streaming reader/writer is
// banned by lint: it breaks under the unzipper@0.12.5 override). The zip it
// writes carries timestamps, so the file bytes are not stable across runs; the
// stable fingerprint is `rowsDigest()` over the parsed cell values.
import { createHash } from "node:crypto";
import ExcelJS from "exceljs";
import {
  ACC_COLS,
  ACCOUNT_FIELDS,
  DEAL_COLS,
  DEAL_FIELDS,
  EXCLUDED_COLS,
  EXCLUDED_TITLE,
  LOG_COLS,
  PRO_COLS,
  PROSPECT_FIELDS,
  REVIEW_COLS,
  REVIEW_STATUS_KEPT_PREFIX,
  REVIEW_STATUS_MERGED_PREFIX,
  REVIEW_STATUS_PENDING,
  SOURCES_COLS,
  SOURCES_TITLE,
  WORKBOOK_SHEETS,
} from "../../../src/domain/fields";
import type { SyntheticAccount, SyntheticDataset, SyntheticDeal, SyntheticProspect } from "./dataset";

export type SheetRows = Record<(typeof WORKBOOK_SHEETS)[number], unknown[][]>;
type Cell = string | number | Date | null;

const FIXED_DATE = new Date(Date.UTC(2026, 11, 17));

const camel = (id: string) => id.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());

/** Same guard as PY cellval (983): text that would run as a formula gets a leading quote. */
function cellval(v: Cell): Cell {
  if (typeof v === "string" && /^[=+\-@]/.test(v) && !/^-?\d/.test(v)) return `'${v}`;
  return v;
}

function isoToDate(v: string | null): Date | null {
  return v ? new Date(`${v}T00:00:00.000Z`) : null;
}

function fieldValue(rec: Record<string, unknown>, id: string, kind: string): Cell {
  const v = rec[camel(id)];
  if (v === undefined || v === null || v === "") return null;
  if (kind === "list") return (v as string[]).join("; ") || null;
  if (kind === "date") return isoToDate(v as string);
  if (kind === "number") return Number(v);
  return v as string;
}

function historyLines(d: SyntheticDataset, accountId: string, prospectId: string | null): string | null {
  const lines = d.events
    .filter((e) => e.type === "field_conflict" && e.accountId === accountId && (e.prospectId ?? null) === prospectId)
    .map((e) => {
      const p = e.payload as { field?: string; current?: string; incoming?: string; source?: string; raw?: string };
      return p.raw ?? `${p.field}: "${p.incoming}" (${p.source}) khác với "${p.current}"`;
    });
  return lines.length ? lines.join("\n") : null;
}

/** Plain cell grids per sheet, in workbook order. Pure: same dataset, same grids. */
export function workbookGrids(d: SyntheticDataset): SheetRows {
  const byAccount = new Map(d.accounts.map((a) => [a.id, a]));
  const tagName = new Map(d.tags.map((t) => [t.id, t.name]));
  const prospectsOf = new Map<string, SyntheticProspect[]>();
  for (const p of d.prospects) prospectsOf.set(p.accountId, [...(prospectsOf.get(p.accountId) ?? []), p]);
  const dealsOf = new Map<string, SyntheticDeal[]>();
  for (const x of d.deals) dealsOf.set(x.accountId, [...(dealsOf.get(x.accountId) ?? []), x]);
  const migrationTags = new Map<string, string[]>();
  for (const t of d.accountTags) {
    if (t.origin !== "migration") continue;
    migrationTags.set(t.accountId, [...(migrationTags.get(t.accountId) ?? []), tagName.get(t.tagId)!]);
  }
  const accountExcel = new Map<string, (typeof ACCOUNT_FIELDS)[number]>(ACCOUNT_FIELDS.map((f) => [f.excel, f]));
  const prospectExcel = new Map<string, (typeof PROSPECT_FIELDS)[number]>(PROSPECT_FIELDS.map((f) => [f.excel, f]));
  const dealExcel = new Map<string, (typeof DEAL_FIELDS)[number]>(DEAL_FIELDS.map((f) => [f.excel, f]));

  const accountRow = (a: SyntheticAccount): Cell[] => {
    const deals = dealsOf.get(a.id) ?? [];
    const computed: Record<string, Cell> = {
      "Key phụ (đã gộp)": null,
      "Campaign / List": (migrationTags.get(a.id) ?? []).join("; ") || null,
      "# Prospects": (prospectsOf.get(a.id) ?? []).length,
      "# Deals": deals.length,
      "Deal value USD": deals.reduce((s, x) => s + (x.amountUsd ? Number(x.amountUsd) : 0), 0),
      "History (dữ liệu khác nhau)": historyLines(d, a.id, null),
      "# Sources": a.sources.length,
    };
    return ACC_COLS.map((col) => {
      if (col in computed) return computed[col]!;
      const f = accountExcel.get(col);
      return f ? fieldValue(a as unknown as Record<string, unknown>, f.id, f.kind) : null;
    });
  };

  const prospectRow = (p: SyntheticProspect): Cell[] => {
    const a = byAccount.get(p.accountId)!;
    const fromAccount: Record<string, Cell> = {
      "Account key": a.accountKey,
      Company: a.company,
      Segment: a.segment,
      Country: a.country,
      Industry: a.industry,
      "Business line": a.businessLine,
      "History (dữ liệu khác nhau)": historyLines(d, a.id, p.id),
    };
    return PRO_COLS.map((col) => {
      if (col in fromAccount) return fromAccount[col]!;
      const f = prospectExcel.get(col);
      return f ? fieldValue(p as unknown as Record<string, unknown>, f.id, f.kind) : null;
    });
  };

  const dealRow = (x: SyntheticDeal): Cell[] => {
    const a = byAccount.get(x.accountId)!;
    return DEAL_COLS.map((col) => {
      if (col === "Account key") return a.accountKey;
      if (col === "Company") return a.company;
      const f = dealExcel.get(col);
      return f ? fieldValue(x as unknown as Record<string, unknown>, f.id, f.kind) : null;
    });
  };

  const reviews = d.reviews.map((r): Cell[] => [
    r.kind === "account" ? "Account" : "Prospect",
    r.aLabel,
    r.aKey,
    r.bLabel,
    r.bKey,
    r.reason,
    null,
    new Date(Date.UTC(r.detectedAt.getUTCFullYear(), r.detectedAt.getUTCMonth(), r.detectedAt.getUTCDate())),
    REVIEW_STATUS_PENDING,
  ]);

  // Decided and broken review rows (the real workbook has only pending ones) so M2 step 4 maps every state:
  // one "Đã gộp" (B was merged away, so Key B no longer resolves), one "Giữ riêng", and one pending row
  // whose Key A resolves to nothing (skipped and reported by migrate-excel).
  const ordered = [...d.accounts].sort((a, b) => a.seq - b.seq);
  const [a1, a2, a3] = [ordered[0]!, ordered[1]!, ordered[2]!];
  const decided = new Date(Date.UTC(2026, 10, 3));
  reviews.push(
    ["Account", a1.company, a1.accountKey, "Synthetic Merged Away Co", "syntheticmergedaway|vn", "Tên gần giống", "Yes", decided, `${REVIEW_STATUS_MERGED_PREFIX} (03/11/2026)`],
    ["Account", a2.company, a2.accountKey, a3.company, a3.accountKey, "Cùng domain", "No", decided, `${REVIEW_STATUS_KEPT_PREFIX} (03/11/2026)`],
    ["Account", "Synthetic Ghost Co", "syntheticghost|zz", a3.company, a3.accountKey, "Tên gần giống", null, decided, REVIEW_STATUS_PENDING],
  );

  // Only the merge-log row that came from the workbook; later imports are app activity, not Excel.
  const log = d.batches.filter((b) => b.note.includes("Lịch sử gộp")).map((b): Cell[] => [
    b.runAt,
    b.fileName,
    b.llmSource,
    b.rowsRead,
    b.accountsNew,
    b.accountsMatched,
    b.prospectsNew,
    b.prospectsMatched,
    b.reviewPairs,
    b.rowsSkipped,
    b.note,
  ]);

  const sources = [...d.sources].sort((a, b) => a.seq - b.seq);
  const sourceSheet: Cell[][] = [
    [SOURCES_TITLE],
    [...SOURCES_COLS],
    ...sources.filter((s) => s.kind === "source").map((s): Cell[] => [s.name, s.type, s.rowsUsed, s.trust, s.link, s.note]),
    [],
    [EXCLUDED_TITLE],
    [...EXCLUDED_COLS],
    ...sources.filter((s) => s.kind === "excluded").map((s): Cell[] => [s.name, s.reason]),
  ];

  const bySeq = <T extends { seq: number }>(xs: T[]) => [...xs].sort((a, b) => a.seq - b.seq);
  return {
    Accounts: [[...ACC_COLS], ...bySeq(d.accounts).map(accountRow)],
    Prospects: [[...PRO_COLS], ...bySeq(d.prospects).map(prospectRow)],
    Deals: [[...DEAL_COLS], ...bySeq(d.deals).map(dealRow)],
    "Cần kiểm tra": [[...REVIEW_COLS], ...reviews],
    "Lịch sử gộp": [[...LOG_COLS], ...log],
    Sources: sourceSheet,
  };
}

export function buildWorkbook(grids: SheetRows): ExcelJS.Workbook {
  const wb = new ExcelJS.Workbook();
  wb.creator = "gtm-system synthetic";
  wb.created = FIXED_DATE;
  wb.modified = FIXED_DATE;
  for (const name of WORKBOOK_SHEETS) {
    const ws = wb.addWorksheet(name);
    for (const row of grids[name]) ws.addRow(row.map((c) => cellval(c as Cell)));
  }
  return wb;
}

export async function syntheticWorkbookBuffer(d: SyntheticDataset): Promise<Buffer> {
  return Buffer.from(await buildWorkbook(workbookGrids(d)).xlsx.writeBuffer());
}

function normalize(v: unknown): string | number | null {
  if (v === undefined || v === null || v === "") return null;
  if (v instanceof Date) return v.toISOString();
  if (typeof v === "object" && v && "richText" in v) return (v as { richText: { text: string }[] }).richText.map((t) => t.text).join("");
  if (typeof v === "number") return v;
  return String(v);
}

/** Read every sheet back (non-streaming load of the whole buffer) as normalized grids. */
export async function readWorkbookGrids(buf: Buffer): Promise<Record<string, (string | number | null)[][]>> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf as unknown as ArrayBuffer);
  const out: Record<string, (string | number | null)[][]> = {};
  wb.eachSheet((ws) => {
    const rows: (string | number | null)[][] = [];
    for (let r = 1; r <= ws.rowCount; r++) {
      const row = ws.getRow(r);
      const cells: (string | number | null)[] = [];
      for (let c = 1; c <= row.cellCount; c++) cells.push(normalize(row.getCell(c).value));
      while (cells.length && cells[cells.length - 1] === null) cells.pop();
      rows.push(cells);
    }
    out[ws.name] = rows;
  });
  return out;
}

/** Stable fingerprint of a workbook's cell values (sheet order, rows, cells). */
export function rowsDigest(grids: Record<string, (string | number | null)[][]>, order: readonly string[] = WORKBOOK_SHEETS): string {
  const h = createHash("sha256");
  for (const name of order) h.update(JSON.stringify([name, grids[name] ?? null]));
  return h.digest("hex");
}

export const SHEET_ORDER = WORKBOOK_SHEETS;
