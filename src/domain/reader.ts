// Research-file reader ported from gtm_merge.py (PY) read_table_rows (347-373):
// decode CSV like PY (utf-8-sig → utf-16 → cp1258 → latin-1), pick the
// delimiter by counting, split rows with Python's csv module semantics, read
// xlsx sheets (skipping README/instruction/list/pivot sheets), and find the
// header row in the first 15 rows. Parses a given Buffer; no other I/O.
// The CSV state machine is a port of CPython 3.9 _csv.c (excel dialect) rather
// than a CSV package: PY splits the text with str.splitlines() first, so a quoted
// field never keeps its line break, and odd quoting follows csv's non-strict rules.
import ExcelJS from "exceljs";
import { type AliasField, mapHeaders, normHeader } from "./aliases";
import { DomainError } from "./errors";
import { pyRegex, pySplitlines, s } from "./normalize";
import { loadXlsx } from "./xlsx";

/** A cell as PY's reader yields it: CSV gives text; openpyxl gives str/int/float/bool/datetime/None. */
export type ReaderCell = string | number | boolean | Date | null;

export type TableRows = {
  /** Sheet title; "" for CSV. */
  sheet: string;
  /** The header row as text (s() of each cell). */
  headers: string[];
  /** Column index → field (PY map_headers, plus D12). */
  mapping: Map<number, AliasField>;
  /** Rows after the header that have at least one non-empty cell. */
  body: ReaderCell[][];
};

/** PY CSV branch: .csv, .tsv and .txt; everything else is opened as a workbook. */
const CSV_SUFFIXES = new Set([".csv", ".tsv", ".txt"]);

/** pathlib suffix of a file name, lowercased. */
export function fileSuffix(name: string): string {
  const base = name.split(/[\\/]/).at(-1) ?? "";
  const i = base.lastIndexOf(".");
  return i > 0 && i < base.length - 1 ? base.slice(i).toLowerCase() : "";
}

/** Python's cp1258 codec for bytes 0x80-0xFF (U+FFFF marks the nine undefined bytes, which make the codec fail). */
const CP1258_HIGH =
  "\u20ac\uffff\u201a\u0192\u201e\u2026\u2020\u2021\u02c6\u2030\uffff\u2039\u0152\uffff\uffff\uffff\uffff\u2018\u2019\u201c\u201d\u2022\u2013\u2014\u02dc\u2122\uffff\u203a\u0153\uffff\uffff\u0178" +
  "\u00a0\u00a1\u00a2\u00a3\u00a4\u00a5\u00a6\u00a7\u00a8\u00a9\u00aa\u00ab\u00ac\u00ad\u00ae\u00af\u00b0\u00b1\u00b2\u00b3\u00b4\u00b5\u00b6\u00b7\u00b8\u00b9\u00ba\u00bb\u00bc\u00bd\u00be\u00bf" +
  "\u00c0\u00c1\u00c2\u0102\u00c4\u00c5\u00c6\u00c7\u00c8\u00c9\u00ca\u00cb\u0300\u00cd\u00ce\u00cf\u0110\u00d1\u0309\u00d3\u00d4\u01a0\u00d6\u00d7\u00d8\u00d9\u00da\u00db\u00dc\u01af\u0303\u00df" +
  "\u00e0\u00e1\u00e2\u0103\u00e4\u00e5\u00e6\u00e7\u00e8\u00e9\u00ea\u00eb\u0301\u00ed\u00ee\u00ef\u0111\u00f1\u0323\u00f3\u00f4\u01a1\u00f6\u00f7\u00f8\u00f9\u00fa\u00fb\u00fc\u01b0\u20ab\u00ff";

function decodeSingleByte(raw: Uint8Array, high: string | null): string | null {
  let out = "";
  for (const b of raw) {
    if (b < 0x80 || high === null) out += String.fromCharCode(b);
    else {
      const c = high[b - 0x80]!;
      if (c === "\uffff") return null;
      out += c;
    }
  }
  return out;
}

/** PY 352-354: the first codec that decodes without error. */
export function decodeLikePy(raw: Uint8Array): string {
  try {
    // utf-8-sig: strict UTF-8, one leading BOM removed.
    return new TextDecoder("utf-8", { fatal: true }).decode(raw);
  } catch {
    // next codec
  }
  if (raw.length % 2 === 0) {
    // Python "utf-16": BOM picks the byte order (and is removed); no BOM means native order (little-endian).
    const be = raw[0] === 0xfe && raw[1] === 0xff;
    const bom = be || (raw[0] === 0xff && raw[1] === 0xfe);
    try {
      return new TextDecoder(be ? "utf-16be" : "utf-16le", { fatal: true, ignoreBOM: true }).decode(bom ? raw.subarray(2) : raw);
    } catch {
      // next codec
    }
  }
  return decodeSingleByte(raw, CP1258_HIGH) ?? decodeSingleByte(raw, null)!;
}

const count = (text: string, ch: string) => text.split(ch).length - 1;
const FIELD_LIMIT = 131_072;

/** csv.reader(lines, delimiter=delim) of CPython 3.9 (excel dialect, non-strict). */
export function pyCsvRows(lines: readonly string[], delim: string): string[][] {
  const START_RECORD = 0, START_FIELD = 1, IN_FIELD = 2, IN_QUOTED_FIELD = 3, QUOTE_IN_QUOTED_FIELD = 4;
  const EOL = null;
  const out: string[][] = [];
  let fields: string[] = [];
  let field: string[] = [];
  let state = START_RECORD;
  const save = () => {
    fields.push(field.join(""));
    field = [];
  };
  const add = (c: string) => {
    if (field.length >= FIELD_LIMIT) throw new DomainError("IMPORT_UNREADABLE", "CSV field larger than the field limit.", { reason: "csv_field_limit" });
    field.push(c);
  };
  const step = (c: string | null) => {
    switch (state) {
      case START_RECORD:
        if (c === EOL) return;
        state = START_FIELD;
      // falls through
      case START_FIELD:
        if (c === EOL) {
          save();
          state = START_RECORD;
        } else if (c === '"') state = IN_QUOTED_FIELD;
        else if (c === delim) save();
        else {
          add(c);
          state = IN_FIELD;
        }
        return;
      case IN_FIELD:
        if (c === EOL) {
          save();
          state = START_RECORD;
        } else if (c === delim) {
          save();
          state = START_FIELD;
        } else add(c);
        return;
      case IN_QUOTED_FIELD:
        if (c === EOL) return;
        if (c === '"') state = QUOTE_IN_QUOTED_FIELD;
        else add(c);
        return;
      case QUOTE_IN_QUOTED_FIELD:
        if (c === '"') {
          add(c);
          state = IN_QUOTED_FIELD;
        } else if (c === delim) {
          save();
          state = START_FIELD;
        } else if (c === EOL) {
          save();
          state = START_RECORD;
        } else {
          add(c);
          state = IN_FIELD;
        }
        return;
    }
  };
  let li = 0;
  for (;;) {
    fields = [];
    field = [];
    state = START_RECORD;
    do {
      if (li >= lines.length) {
        if (field.length !== 0 || state === IN_QUOTED_FIELD) {
          save();
          out.push(fields);
        }
        return out;
      }
      for (const c of lines[li++]!) {
        if (c === "\0") throw new DomainError("IMPORT_UNREADABLE", "CSV line contains NUL.", { reason: "csv_nul" });
        step(c);
      }
      step(EOL);
    } while (state !== START_RECORD);
    out.push(fields);
  }
}

/** PY 351-357: decoded text → grid of rows. */
export function csvGrid(raw: Uint8Array, suffix: string): string[][] {
  const text = decodeLikePy(raw);
  let delim = suffix === ".tsv" || count(text, "\t") > count(text, ",") ? "\t" : ",";
  if (count(text, ";") > count(text, delim) * 2) delim = ";";
  return pyCsvRows(pySplitlines(text), delim);
}

const SKIP_SHEET_RE = pyRegex(String.raw`readme|huong dan|instruction|lists?$|pivot`);

const pad = (n: number, w: number) => String(n).padStart(w, "0");

const EXCEL_EPOCH_MS = Date.UTC(1899, 11, 30);
/** openpyxl TIMEDELTA_RE: an elapsed-time format ([h]:mm, [mm]:ss, …), looked up in the first format section. */
const DURATION_RE = /\[hh?\]|\[mm?\]|\[ss?\]/i;

/** Python str(timedelta): "10:30:00", "1 day, 12:00:00", "2 days, 6:00:00.500000". */
function durationText(ms: number): string {
  const days = Math.floor(ms / 86_400_000);
  const rest = ms - days * 86_400_000;
  const sec = Math.floor(rest / 1000);
  const time = `${Math.floor(sec / 3600)}:${pad(Math.floor(sec / 60) % 60, 2)}:${pad(sec % 60, 2)}${rest % 1000 ? `.${pad((rest % 1000) * 1000, 6)}` : ""}`;
  return days ? `${days} day${Math.abs(days) === 1 ? "" : "s"}, ${time}` : time;
}

/** openpyxl (data_only) value of an exceljs cell. */
function cellValue(cell: ExcelJS.Cell | undefined): ReaderCell {
  if (!cell || cell.type === ExcelJS.ValueType.Merge) return null; // openpyxl: only the merge's top-left cell has a value
  // An elapsed-time cell: openpyxl yields datetime.timedelta, whose s() is str(timedelta).
  if (cell.value instanceof Date && DURATION_RE.test((cell.numFmt ?? "").split(";")[0]!)) return durationText(cell.value.getTime() - EXCEL_EPOCH_MS);
  return plain(cell.value);
}

function plain(v: ExcelJS.CellValue | undefined): ReaderCell {
  if (v === null || v === undefined) return null;
  if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") return v;
  if (v instanceof Date) {
    // A time-only cell (serial < 1): openpyxl yields datetime.time, whose s() is str(time) "HH:MM:SS[.ffffff]".
    if (v.getUTCFullYear() === 1899 && v.getUTCMonth() === 11 && v.getUTCDate() === 30) {
      const ms = v.getUTCMilliseconds();
      return `${pad(v.getUTCHours(), 2)}:${pad(v.getUTCMinutes(), 2)}:${pad(v.getUTCSeconds(), 2)}${ms ? `.${pad(ms * 1000, 6)}` : ""}`;
    }
    return v;
  }
  if ("richText" in v) return v.richText.map((r) => r.text).join("");
  if ("formula" in v || "sharedFormula" in v) return plain((v as ExcelJS.CellFormulaValue).result as ExcelJS.CellValue);
  if ("error" in v) return v.error;
  if ("hyperlink" in v) return typeof v.text === "string" ? v.text : plain(v.text as ExcelJS.CellValue);
  return null;
}

/**
 * openpyxl read-only iter_rows(values_only=True): rows 1..max_row, each padded to
 * columns 1..max_column. D17: the size is the real extent of the cells; openpyxl
 * trusts the sheet's <dimension> tag and drops cells outside a tag that is too small.
 */
/** Physical rows a sheet may have before the grid is built (an import keeps ≤ 5,000 body rows). */
export const MAX_SHEET_ROWS = 50_000;

function sheetGrid(ws: ExcelJS.Worksheet): ReaderCell[][] {
  const maxRow = ws.rowCount;
  if (maxRow > MAX_SHEET_ROWS) throw new DomainError("IMPORT_TOO_MANY_ROWS", "A sheet has too many rows.", { rows: maxRow });
  let maxCol = 0;
  ws.eachRow({ includeEmpty: false }, (row) => {
    row.eachCell({ includeEmpty: false }, (_c, col) => {
      if (col > maxCol) maxCol = col;
    });
  });
  if (maxRow === 0 || maxCol === 0) return [[null]];
  const grid: ReaderCell[][] = [];
  for (let r = 1; r <= maxRow; r++) {
    const row = ws.findRow(r);
    const cells: ReaderCell[] = [];
    for (let c = 1; c <= maxCol; c++) cells.push(row ? cellValue(row.findCell(c)) : null);
    grid.push(cells);
  }
  return grid;
}

async function xlsxGrids(raw: Uint8Array): Promise<[string, ReaderCell[][]][]> {
  let wb: ExcelJS.Workbook;
  try {
    wb = await loadXlsx(raw);
  } catch (e) {
    // The zip-bomb guard's own refusals (too large / unreadable) keep their code.
    if (e instanceof DomainError) throw e;
    throw new DomainError("IMPORT_UNREADABLE", "The workbook could not be read.", { reason: "xlsx" });
  }
  const grids: [string, ReaderCell[][]][] = [];
  for (const ws of wb.worksheets) {
    if (SKIP_SHEET_RE.test(normHeader(ws.name))) continue;
    grids.push([ws.name, sheetGrid(ws)]);
  }
  return grids;
}

/** PY read_table_rows (347): every sheet/CSV that has a recognisable header row in its first 15 rows. */
export async function readTableRows(raw: Uint8Array, fileName: string): Promise<TableRows[]> {
  const suffix = fileSuffix(fileName);
  const grids: [string, ReaderCell[][]][] = CSV_SUFFIXES.has(suffix) ? [["", csvGrid(raw, suffix)]] : await xlsxGrids(raw);
  const out: TableRows[] = [];
  for (const [sheet, grid] of grids) {
    for (let hi = 0; hi < Math.min(grid.length, 15); hi++) {
      const headers = grid[hi]!.map((x) => s(x));
      const mapping = mapHeaders(headers);
      const fields = new Set(mapping.values());
      if (fields.has("company") || (fields.has("full_name") && (fields.has("email") || fields.has("linkedin")))) {
        const body = grid.slice(hi + 1).filter((r) => r.some((x) => s(x)));
        out.push({ sheet, headers, mapping, body });
        break;
      }
    }
  }
  return out;
}
