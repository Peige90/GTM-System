// loadXlsx (src/domain/xlsx.ts): a workbook whose table part is linked by an
// absolute path makes exceljs 4.4.0 throw a TypeError on load; the repair drops
// the unresolved table and the cells read normally (found on the real workbook
// in G3, reproduced here with synthetic content).
import { createRequire } from "node:module";
import { crc32, deflateRawSync } from "node:zlib";
import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import { readTableRows } from "@/domain/reader";
import { checkZipExpansion, loadXlsx } from "@/domain/xlsx";

// jszip is exceljs' own dependency (test-only use, resolved from exceljs).
const JSZip = createRequire(createRequire(import.meta.url).resolve("exceljs"))("jszip") as {
  loadAsync(b: Uint8Array): Promise<{ file(n: string): { async(t: "string"): Promise<string> } | null; file(n: string, d: string): void; generateAsync(o: { type: "uint8array" }): Promise<Uint8Array>; files: Record<string, unknown> }>;
};

async function workbookWithAbsoluteTablePath(): Promise<Uint8Array> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Leads");
  ws.addTable({ name: "T1", ref: "A1", headerRow: true, columns: [{ name: "Company" }, { name: "Country" }], rows: [["Acme", "Vietnam"], ["Beta", "Singapore"]] });
  const zip = await JSZip.loadAsync(new Uint8Array(await wb.xlsx.writeBuffer()));
  const relName = Object.keys(zip.files).find((n) => /xl\/worksheets\/_rels\/sheet1\.xml\.rels$/.test(n))!;
  const rels = await zip.file(relName)!.async("string");
  zip.file(relName, rels.replace(/Target="\.\.\/tables\//g, 'Target="/xl/tables/'));
  return zip.generateAsync({ type: "uint8array" });
}

describe("loadXlsx", () => {
  it("plain exceljs fails on an unresolved table part; loadXlsx and the reader read the cells", async () => {
    const buf = await workbookWithAbsoluteTablePath();
    await expect(new ExcelJS.Workbook().xlsx.load(buf as unknown as ArrayBuffer)).rejects.toThrow(TypeError);
    const wb = await loadXlsx(buf);
    expect(wb.getWorksheet("Leads")!.getRow(2).getCell(1).value).toBe("Acme");
    const [t] = await readTableRows(buf, "leads.xlsx");
    expect(t!.body.map((r) => r[0])).toEqual(["Acme", "Beta"]);
  });
});

describe("zip-bomb guard (G3 security review)", () => {
  async function withEntry(name: string, bytes: Uint8Array, patchSize?: number): Promise<Uint8Array> {
    const wb = new ExcelJS.Workbook();
    wb.addWorksheet("Leads").addRow(["Company"]);
    const zip = (await JSZip.loadAsync(new Uint8Array(await wb.xlsx.writeBuffer()))) as unknown as { file(n: string, d: Uint8Array, o: object): void; generateAsync(o: object): Promise<Uint8Array> };
    zip.file(name, bytes, { compression: "DEFLATE", compressionOptions: { level: 9 } });
    const out = await zip.generateAsync({ type: "uint8array", compression: "DEFLATE" });
    if (patchSize === undefined) return out;
    // Lie in the central directory: claim a tiny uncompressed size for the added entry.
    const b = Buffer.from(out);
    for (let i = 0; i + 46 < b.length; i++) {
      if (b.readUInt32LE(i) !== 0x02014b50) continue;
      if (b.subarray(i + 46, i + 46 + b.readUInt16LE(i + 28)).toString() === name) b.writeUInt32LE(patchSize, i + 24);
    }
    return new Uint8Array(b);
  }

  it("a 45 MB entry of zeros (a few KB compressed) is refused before exceljs parses it, also when the header lies", async () => {
    const bomb = await withEntry("xl/media/bomb.bin", new Uint8Array(45 * 1024 * 1024));
    expect(bomb.byteLength).toBeLessThan(200_000);
    await expect(loadXlsx(bomb)).rejects.toMatchObject({ code: "IMPORT_TOO_LARGE" });
    await expect(readTableRows(bomb, "bomb.xlsx")).rejects.toMatchObject({ code: "IMPORT_TOO_LARGE" });
    const liar = await withEntry("xl/media/bomb.bin", new Uint8Array(45 * 1024 * 1024), 10);
    await expect(checkZipExpansion(liar)).rejects.toMatchObject({ code: "IMPORT_TOO_LARGE" });
  }, 60_000);

  it("the total and the number of entries are capped too; a normal workbook passes", async () => {
    const two = await withEntry("xl/media/a.bin", new Uint8Array(2 * 1024 * 1024));
    expect(await checkZipExpansion(two, { entryBytes: 3 * 1024 * 1024, totalBytes: 10 * 1024 * 1024, entries: 100 })).toBeGreaterThan(2 * 1024 * 1024);
    await expect(checkZipExpansion(two, { entryBytes: 3 * 1024 * 1024, totalBytes: 2 * 1024 * 1024, entries: 100 })).rejects.toMatchObject({ code: "IMPORT_TOO_LARGE" });
    await expect(checkZipExpansion(two, { entryBytes: 3 * 1024 * 1024, totalBytes: 10 * 1024 * 1024, entries: 2 })).rejects.toMatchObject({ code: "IMPORT_TOO_LARGE" });
    await expect(checkZipExpansion(new Uint8Array([1, 2, 3]))).rejects.toMatchObject({ code: "IMPORT_UNREADABLE" });
  });
});


// Hand-built zips that a hand-written directory parser reads differently from JSZip (security re-check, G3).
function localHeader(name: string, method: number, data: Buffer, crc: number, usize: number): Buffer {
  const n = Buffer.from(name);
  const h = Buffer.alloc(30);
  h.writeUInt32LE(0x04034b50, 0);
  h.writeUInt16LE(20, 4);
  h.writeUInt16LE(method, 8);
  h.writeUInt32LE(crc >>> 0, 14);
  h.writeUInt32LE(data.length, 18);
  h.writeUInt32LE(usize, 22);
  h.writeUInt16LE(n.length, 26);
  return Buffer.concat([h, n, data]);
}
function centralHeader(name: string, method: number, clen: number, crc: number, usize: number, off: number): Buffer {
  const n = Buffer.from(name);
  const h = Buffer.alloc(46);
  h.writeUInt32LE(0x02014b50, 0);
  h.writeUInt16LE(20, 4);
  h.writeUInt16LE(20, 6);
  h.writeUInt16LE(method, 10);
  h.writeUInt32LE(crc >>> 0, 16);
  h.writeUInt32LE(clen, 20);
  h.writeUInt32LE(usize, 24);
  h.writeUInt16LE(n.length, 28);
  h.writeUInt32LE(off, 42);
  return Buffer.concat([h, n]);
}
const BIG = 50 * 1024 * 1024;

describe("zip-bomb guard against parser differentials (security re-check)", () => {
  it("guard and exceljs share one JSZip version", () => {
    const own = createRequire(import.meta.url)("jszip/package.json") as { version: string };
    const excel = createRequire(createRequire(import.meta.url).resolve("exceljs"))("jszip/package.json") as { version: string };
    expect(own.version).toBe(excel.version);
  });

  it("shifted offsets: a decoy directory points at a 5-byte entry, JSZip reads the second one (PoC) → IMPORT_TOO_LARGE", async () => {
    const decoyData = Buffer.from("hello");
    const decoyL = localHeader("a.xml", 0, decoyData, crc32(decoyData), 5);
    const big = Buffer.alloc(BIG, 0x41);
    const bombC = deflateRawSync(big, { level: 9 });
    const realL = localHeader("xl/b.xml", 8, bombC, crc32(big), big.length);
    const X = realL.length + 16;
    const decoyCD = centralHeader("a.xml", 0, 5, crc32(decoyData), 5, 0);
    const E = X + decoyCD.length + 16;
    const realCD = centralHeader("xl/b.xml", 8, bombC.length, crc32(big), big.length, 0);
    const total = E + X + realCD.length;
    const buf = Buffer.alloc(total + 22);
    decoyL.copy(buf, 0);
    decoyCD.copy(buf, X);
    realL.copy(buf, E);
    realCD.copy(buf, E + X);
    buf.writeUInt32LE(0x06054b50, total);
    buf.writeUInt16LE(1, total + 8);
    buf.writeUInt16LE(1, total + 10);
    buf.writeUInt32LE(realCD.length, total + 12);
    buf.writeUInt32LE(X, total + 16);
    expect(buf.length).toBeLessThan(300_000);
    await expect(checkZipExpansion(new Uint8Array(buf))).rejects.toMatchObject({ code: "IMPORT_TOO_LARGE" });
    await expect(loadXlsx(new Uint8Array(buf))).rejects.toMatchObject({ code: "IMPORT_TOO_LARGE" });
  }, 60_000);

  it("ZIP64 directory (EOCD fields 0xFFFF / 0xFFFFFFFF) pointing at a bomb → IMPORT_TOO_LARGE", async () => {
    const big = Buffer.alloc(BIG, 0x41);
    const bombC = deflateRawSync(big, { level: 9 });
    const L = localHeader("xl/b.xml", 8, bombC, crc32(big), big.length);
    const CD = centralHeader("xl/b.xml", 8, bombC.length, crc32(big), big.length, 0);
    const cdOff = L.length;
    const z64 = Buffer.alloc(56);
    z64.writeUInt32LE(0x06064b50, 0);
    z64.writeBigUInt64LE(BigInt(44), 4);
    z64.writeUInt16LE(45, 12);
    z64.writeUInt16LE(45, 14);
    z64.writeBigUInt64LE(BigInt(1), 24);
    z64.writeBigUInt64LE(BigInt(1), 32);
    z64.writeBigUInt64LE(BigInt(CD.length), 40);
    z64.writeBigUInt64LE(BigInt(cdOff), 48);
    const z64Off = cdOff + CD.length;
    const loc = Buffer.alloc(20);
    loc.writeUInt32LE(0x07064b50, 0);
    loc.writeBigUInt64LE(BigInt(z64Off), 8);
    loc.writeUInt32LE(1, 16);
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(0xffff, 8);
    eocd.writeUInt16LE(0xffff, 10);
    eocd.writeUInt32LE(0xffffffff, 12);
    eocd.writeUInt32LE(0xffffffff, 16);
    const buf = Buffer.concat([L, CD, z64, loc, eocd]);
    // JSZip takes the ZIP64 path and finds the entry: the guard measures what JSZip inflates.
    const files = Object.keys((await (JSZip as unknown as { loadAsync(b: Buffer): Promise<{ files: Record<string, unknown> }> }).loadAsync(buf)).files);
    expect(files).toEqual(["xl/b.xml"]);
    await expect(checkZipExpansion(new Uint8Array(buf))).rejects.toMatchObject({ code: "IMPORT_TOO_LARGE" });
  }, 60_000);
});
