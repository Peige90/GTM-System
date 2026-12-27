// xlsx loading for imports and the migration (exceljs, non-streaming).
//   1. Zip-bomb guard (G3 security review, re-check): the zip is parsed ONCE, by
//      JSZip — the library exceljs itself uses for `xlsx.load` — so the guard and
//      exceljs see the same directory (JSZip's own reading of shifted offsets,
//      prepended bytes and ZIP64 included; a hand-written parser was bypassed by a
//      decoy directory). Every entry is then inflated through JSZip's stream with
//      a running byte count, stopped as soon as it passes the per-entry or total
//      cap; header sizes are never trusted. Over a cap → IMPORT_TOO_LARGE; a file
//      JSZip cannot read → IMPORT_UNREADABLE. exceljs then loads the same bytes
//      with the same JSZip (3.10.2, pinned in package.json to exceljs' own version;
//      tests/unit/xlsx-load.test.ts checks they resolve to one version), so it reads
//      the directory the guard measured.
//   2. One repair: a sheet whose Excel table parts are linked by a path exceljs
//      4.4.0 does not resolve gets `undefined` tables after reconcile, and
//      `workbook.model = …` then throws a TypeError (worksheet.js `tables.reduce`).
//      Cell values do not depend on table parts, so unresolved ones are dropped.
// Pure parsing of a given buffer (no file or network I/O).
import ExcelJS from "exceljs";
import JSZip from "jszip";
import { DomainError } from "./errors";

export type ZipLimits = { entryBytes: number; totalBytes: number; entries: number };
/** An upload is ≤ 4 MB; real workbooks expand to a few MB. */
export const XLSX_LIMITS: ZipLimits = { entryBytes: 40 * 1024 * 1024, totalBytes: 80 * 1024 * 1024, entries: 5_000 };

const unreadable = (reason: string) => new DomainError("IMPORT_UNREADABLE", "The workbook could not be read.", { reason });
const tooLarge = () => new DomainError("IMPORT_TOO_LARGE", "The workbook expands beyond the size limit.");

type Chunked = {
  on(ev: "data", fn: (chunk: Uint8Array) => void): Chunked;
  on(ev: "error", fn: (e: unknown) => void): Chunked;
  on(ev: "end", fn: () => void): Chunked;
  resume(): Chunked;
  pause(): Chunked;
};

/** Inflates one entry through JSZip's stream, counting bytes; rejects as soon as `room` is passed. */
function inflateCounted(file: JSZip.JSZipObject, room: number): Promise<number> {
  return new Promise((resolve, reject) => {
    let n = 0;
    let done = false;
    const s = (file as unknown as { internalStream(t: "uint8array"): Chunked }).internalStream("uint8array");
    s.on("data", (chunk) => {
      if (done) return;
      n += chunk.length;
      if (n > room) {
        done = true;
        s.pause();
        reject(tooLarge());
      }
    })
      .on("error", () => {
        if (done) return;
        done = true;
        reject(unreadable("zip_inflate"));
      })
      .on("end", () => {
        if (done) return;
        done = true;
        resolve(n);
      })
      .resume();
  });
}

/** Reads the zip with JSZip and inflates every entry under the limits; returns the total expanded size. */
export async function checkZipExpansion(raw: Uint8Array, limits: ZipLimits = XLSX_LIMITS): Promise<number> {
  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(raw);
  } catch {
    throw unreadable("zip_directory");
  }
  const files = Object.values(zip.files).filter((f) => !f.dir);
  if (Object.keys(zip.files).length > limits.entries) throw tooLarge();
  let total = 0;
  for (const f of files) total += await inflateCounted(f, Math.min(limits.entryBytes, limits.totalBytes - total));
  return total;
}

type Reconcile = (model: { worksheets?: ({ tables?: unknown[] } | undefined)[] }, options: unknown) => void;

export async function loadXlsx(raw: Uint8Array, limits: ZipLimits = XLSX_LIMITS): Promise<ExcelJS.Workbook> {
  await checkZipExpansion(raw, limits);
  const wb = new ExcelJS.Workbook();
  const x = wb.xlsx as unknown as { reconcile: Reconcile };
  const reconcile = x.reconcile.bind(x);
  x.reconcile = (model, options) => {
    reconcile(model, options);
    for (const ws of model.worksheets ?? []) if (ws && Array.isArray(ws.tables)) ws.tables = ws.tables.filter((t) => t !== undefined && t !== null);
  };
  await wb.xlsx.load(raw as unknown as ArrayBuffer);
  return wb;
}
