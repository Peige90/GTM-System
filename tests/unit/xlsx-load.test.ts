// loadXlsx (src/domain/xlsx.ts): a workbook whose table part is linked by an
// absolute path makes exceljs 4.4.0 throw a TypeError on load; the repair drops
// the unresolved table and the cells read normally (found on the real workbook
// in G3, reproduced here with synthetic content).
import { createRequire } from "node:module";
import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import { readTableRows } from "@/domain/reader";
import { loadXlsx } from "@/domain/xlsx";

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
