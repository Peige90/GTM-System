// Workbook writing for the exports (PLAN M6), exceljs non-streaming (the
// streaming writer is lint-banned). Formula / CSV injection (gate G5): a cell
// value is only ever written as a typed string, number or date — never as an
// exceljs `{ formula }` — so Excel stores text starting with `=`, `+`, `-`, `@`,
// tab or CR as a string cell (t="s") and never evaluates it on open. Those cells
// also get the Text number format ("@"), so editing such a cell in Excel later
// (F2, Enter) keeps it text instead of turning it into a formula. The value
// itself is unchanged (no leading apostrophe, unlike PY cellval 983), so a
// re-import reads back exactly what was exported (AC-12).
// Carriage returns: exceljs writes a CR raw into the XML, and every XML parser
// (Excel, openpyxl, exceljs) normalises a raw CR to LF, so "a\r\nb" would come
// back as "a\nb" and a re-import would see a changed Notes cell. The written
// parts are patched so a CR is the character reference `&#13;`, which parsers
// keep. (exceljs drops the other C0 controls XML 1.0 cannot hold — 0x00-0x08,
// 0x0B, 0x0C, 0x0E-0x1F; openpyxl refuses them outright, so PY workbooks never
// carry them: a known limit, gate G5 report.)
import ExcelJS from "exceljs";
import JSZip from "jszip";

export type XCell = string | number | Date | null;

/** Text a spreadsheet would treat as the start of a formula (or a CSV injection payload). */
export const FORMULA_LEAD = /^[=+\-@\t\r]/;

/** True when `v` would be read as a formula if typed into a cell. */
export const isFormulaLike = (v: unknown): v is string => typeof v === "string" && FORMULA_LEAD.test(v);

export type SheetSpec = {
  name: string;
  rows: XCell[][];
  /** Bold first row and frozen panes (PY freeze_panes 'C2'); off for the Sources sheet's titled blocks. */
  header?: boolean;
  /** Date cells shown with time (merge log). */
  dateFormat?: string;
};

/** Adds the sheet; returns whether any text cell holds a CR. */
function addSheet(wb: ExcelJS.Workbook, spec: SheetSpec): boolean {
  let cr = false;
  const ws = wb.addWorksheet(spec.name);
  for (const r of spec.rows) {
    const row = ws.addRow(r.map((v) => (v === "" ? null : v)));
    r.forEach((v, i) => {
      if (typeof v === "string" && v.includes("\r")) cr = true;
      if (isFormulaLike(v)) row.getCell(i + 1).numFmt = "@";
      else if (v instanceof Date) row.getCell(i + 1).numFmt = spec.dateFormat ?? "yyyy-mm-dd";
    });
  }
  if (spec.header !== false && spec.rows.length) {
    ws.getRow(1).font = { bold: true };
    ws.views = [{ state: "frozen", xSplit: 2, ySplit: 1 }];
  }
  return cr;
}

/** The parts that hold cell text: a raw CR there can only come from a cell value (exceljs writes none of its own). */
const TEXT_PARTS = /^xl\/(sharedStrings|worksheets\/sheet\d+)\.xml$/;

/** The workbook bytes of the given sheets, in order. */
export async function workbookBytes(sheets: readonly SheetSpec[], at: Date): Promise<Uint8Array> {
  const wb = new ExcelJS.Workbook();
  wb.creator = "GTM System";
  wb.created = at;
  wb.modified = at;
  let cr = false;
  for (const s of sheets) cr = addSheet(wb, s) || cr;
  const bytes = new Uint8Array(await wb.xlsx.writeBuffer());
  if (!cr) return bytes;
  const zip = await JSZip.loadAsync(bytes);
  for (const name of Object.keys(zip.files).filter((n) => TEXT_PARTS.test(n))) {
    const xml = await zip.file(name)!.async("string");
    if (xml.includes("\r")) zip.file(name, xml.replaceAll("\r", "&#13;"));
  }
  return zip.generateAsync({ type: "uint8array", compression: "DEFLATE" });
}

/** Excel's limit on the characters of one cell. */
export const EXCEL_CELL_MAX = 32_767;

/** Cells longer than Excel shows (it truncates them on open): counted, never logged with their text. */
export const countLongCells = (sheets: readonly SheetSpec[]): number =>
  sheets.reduce((n, s) => n + s.rows.reduce((m, r) => m + r.filter((v) => typeof v === "string" && v.length > EXCEL_CELL_MAX).length, 0), 0);

/** A date-only value (YYYY-MM-DD) as the UTC-midnight Date exceljs writes as that calendar day. */
export const dateCell = (v: string | null | undefined): Date | null => (v ? new Date(`${v.slice(0, 10)}T00:00:00.000Z`) : null);
