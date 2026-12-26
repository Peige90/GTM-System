// loadXlsx (src/domain/xlsx.ts): a workbook whose table part is linked by an
// absolute path makes exceljs 4.4.0 throw a TypeError on load; the repair drops
// the unresolved table and the cells read normally (found on the real workbook
// in G3, reproduced here with synthetic content).
import { createRequire } from "node:module";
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
    // Lie in the central directory: claim a tiny uncompressed size for every entry.
    const b = Buffer.from(out);
    for (let i = 0; i + 46 < b.length; i++) if (b.readUInt32LE(i) === 0x02014b50) b.writeUInt32LE(patchSize, i + 24);
    return new Uint8Array(b);
  }

  it("a 45 MB entry of zeros (a few KB compressed) is refused before exceljs parses it, also when the header lies", async () => {
    const bomb = await withEntry("xl/media/bomb.bin", new Uint8Array(45 * 1024 * 1024));
    expect(bomb.byteLength).toBeLessThan(200_000);
    await expect(loadXlsx(bomb)).rejects.toMatchObject({ code: "IMPORT_TOO_LARGE" });
    await expect(readTableRows(bomb, "bomb.xlsx")).rejects.toMatchObject({ code: "IMPORT_TOO_LARGE" });
    const liar = await withEntry("xl/media/bomb.bin", new Uint8Array(45 * 1024 * 1024), 10);
    expect(() => checkZipExpansion(liar)).toThrow(expect.objectContaining({ code: "IMPORT_TOO_LARGE" }));
  }, 60_000);

  it("the total and the number of entries are capped too; a normal workbook passes", async () => {
    const two = await withEntry("xl/media/a.bin", new Uint8Array(2 * 1024 * 1024));
    expect(checkZipExpansion(two, { entryBytes: 3 * 1024 * 1024, totalBytes: 10 * 1024 * 1024, entries: 100 })).toBeGreaterThan(2 * 1024 * 1024);
    expect(() => checkZipExpansion(two, { entryBytes: 3 * 1024 * 1024, totalBytes: 2 * 1024 * 1024, entries: 100 })).toThrow(expect.objectContaining({ code: "IMPORT_TOO_LARGE" }));
    expect(() => checkZipExpansion(two, { entryBytes: 3 * 1024 * 1024, totalBytes: 10 * 1024 * 1024, entries: 2 })).toThrow(expect.objectContaining({ code: "IMPORT_TOO_LARGE" }));
    expect(() => checkZipExpansion(new Uint8Array([1, 2, 3]))).toThrow(expect.objectContaining({ code: "IMPORT_UNREADABLE" }));
  });
});
