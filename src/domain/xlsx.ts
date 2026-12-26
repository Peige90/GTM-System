// xlsx loading for imports and the migration (exceljs, non-streaming).
//   1. Zip-bomb guard (G3 security review): before exceljs sees the bytes, every
//      zip entry is inflated with a hard output limit (node:zlib maxOutputLength),
//      per entry and in total, and the number of entries is capped. Header sizes
//      are never trusted: the limit is on what inflating actually produces. Over a
//      limit → IMPORT_TOO_LARGE; a zip this reader does not handle (ZIP64, other
//      compression methods, broken directory) → IMPORT_UNREADABLE.
//   2. One repair: a sheet whose Excel table parts are linked by a path exceljs
//      4.4.0 does not resolve gets `undefined` tables after reconcile, and
//      `workbook.model = …` then throws a TypeError (worksheet.js `tables.reduce`).
//      Cell values do not depend on table parts, so unresolved ones are dropped.
// Pure parsing of a given buffer (no file or network I/O).
import { inflateRawSync } from "node:zlib";
import ExcelJS from "exceljs";
import { DomainError } from "./errors";

export type ZipLimits = { entryBytes: number; totalBytes: number; entries: number };
/** An upload is ≤ 4 MB; real workbooks expand to a few MB. */
export const XLSX_LIMITS: ZipLimits = { entryBytes: 40 * 1024 * 1024, totalBytes: 80 * 1024 * 1024, entries: 5_000 };

const unreadable = (reason: string) => new DomainError("IMPORT_UNREADABLE", "The workbook could not be read.", { reason });
const tooLarge = () => new DomainError("IMPORT_TOO_LARGE", "The workbook expands beyond the size limit.");

/** Inflates every entry under the limits (throws DomainError); returns the total expanded size. */
export function checkZipExpansion(raw: Uint8Array, limits: ZipLimits = XLSX_LIMITS): number {
  const buf = Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength);
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 0xffff); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw unreadable("zip_directory");
  const count = buf.readUInt16LE(eocd + 10);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  if (count === 0xffff || cdOffset === 0xffffffff) throw unreadable("zip64");
  if (count > limits.entries) throw tooLarge();
  let pos = cdOffset;
  let total = 0;
  for (let n = 0; n < count; n++) {
    if (pos + 46 > buf.length || buf.readUInt32LE(pos) !== 0x02014b50) throw unreadable("zip_entry");
    const method = buf.readUInt16LE(pos + 10);
    const compressed = buf.readUInt32LE(pos + 20);
    const local = buf.readUInt32LE(pos + 42);
    pos += 46 + buf.readUInt16LE(pos + 28) + buf.readUInt16LE(pos + 30) + buf.readUInt16LE(pos + 32);
    if (local + 30 > buf.length || buf.readUInt32LE(local) !== 0x04034b50) throw unreadable("zip_local_header");
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    if (compressed === 0xffffffff || start + compressed > buf.length) throw unreadable("zip_bounds");
    const data = buf.subarray(start, start + compressed);
    const room = Math.min(limits.entryBytes, limits.totalBytes - total);
    let size: number;
    if (method === 0) size = compressed;
    else if (method === 8) {
      try {
        size = inflateRawSync(data, { maxOutputLength: room + 1 }).length;
      } catch (e) {
        if (e instanceof RangeError || (e as { code?: string }).code === "ERR_BUFFER_TOO_LARGE") throw tooLarge();
        throw unreadable("zip_inflate");
      }
    } else throw unreadable("zip_method");
    if (size > room) throw tooLarge();
    total += size;
  }
  return total;
}

type Reconcile = (model: { worksheets?: ({ tables?: unknown[] } | undefined)[] }, options: unknown) => void;

export async function loadXlsx(raw: Uint8Array, limits: ZipLimits = XLSX_LIMITS): Promise<ExcelJS.Workbook> {
  checkZipExpansion(raw, limits);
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
