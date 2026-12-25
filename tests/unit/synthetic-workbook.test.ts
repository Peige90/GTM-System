import { readFileSync } from "node:fs";
import path from "node:path";
import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import { ACC_COLS, DEAL_COLS, LOG_COLS, PRO_COLS, REVIEW_COLS, WORKBOOK_SHEETS } from "@/domain/fields";
import { generateDataset } from "../../scripts/lib/synthetic/dataset";
import { readWorkbookGrids, rowsDigest, syntheticWorkbookBuffer } from "../../scripts/lib/synthetic/workbook";

const expected = JSON.parse(
  readFileSync(path.resolve(import.meta.dirname, "../oracle/synthetic/expected-counts.json"), "utf8"),
) as { seed: number; today: string; workbook: { dataRows: Record<string, number>; rowsDigest: string; sources: { source: number; excluded: number } } };

describe("exceljs under the unzipper@0.12.5 override", () => {
  it("round-trips a workbook through writeBuffer → xlsx.load (non-streaming)", async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet("Accounts");
    ws.addRow(["Company", "Country", "Last touch"]);
    ws.addRow(["Công ty Tổng hợp ABC", "Vietnam", new Date(Date.UTC(2026, 0, 2))]);
    const back = await readWorkbookGrids(Buffer.from(await wb.xlsx.writeBuffer()));
    expect(back.Accounts).toEqual([["Company", "Country", "Last touch"], ["Công ty Tổng hợp ABC", "Vietnam", "2026-01-02T00:00:00.000Z"]]);
  });
});

describe("synthetic 6-sheet workbook (G0b 4b/4c)", () => {
  // Builds and re-reads a 5,000-row workbook (~2 s idle): the 5 s default is too tight on a loaded machine.
  it("has the sheets, headers and data rows gtm_merge.py reads, and the recorded digest", { timeout: 30_000 }, async () => {
    const d = generateDataset({ seed: expected.seed, today: expected.today as `${number}-${number}-${number}` });
    const grids = await readWorkbookGrids(await syntheticWorkbookBuffer(d));
    expect(Object.keys(grids)).toEqual([...WORKBOOK_SHEETS]);
    expect(grids.Accounts![0]).toEqual([...ACC_COLS]);
    expect(grids.Prospects![0]).toEqual([...PRO_COLS]);
    expect(grids.Deals![0]).toEqual([...DEAL_COLS]);
    expect(grids["Cần kiểm tra"]![0]).toEqual([...REVIEW_COLS]);
    expect(grids["Lịch sử gộp"]![0]).toEqual([...LOG_COLS]);
    for (const [sheet, n] of Object.entries(expected.workbook.dataRows)) expect(grids[sheet]!.length - 1, sheet).toBe(n);
    const src = grids.Sources!;
    expect(src[0]).toEqual(["Nguồn đã gộp"]);
    expect(src[1]).toEqual(["Source", "Loại", "Số dòng dùng", "Độ tin cậy", "Link", "Ghi chú"]);
    const excl = src.findIndex((r) => r[0] === "File" && r[1] === "Lý do");
    expect(excl).toBeGreaterThan(1);
    expect(src.slice(2, excl - 2)).toHaveLength(expected.workbook.sources.source);
    expect(src.slice(excl + 1)).toHaveLength(expected.workbook.sources.excluded);
    const states = grids["Cần kiểm tra"]!.slice(1).map((r) => String(r[8] ?? ""));
    expect(states.filter((x) => x === "Chờ bạn chọn")).toHaveLength(33);
    expect(states.filter((x) => x.startsWith("Đã gộp ("))).toHaveLength(1);
    expect(states.filter((x) => x.startsWith("Giữ riêng ("))).toHaveLength(1);
    expect(rowsDigest(grids)).toBe(expected.workbook.rowsDigest);
  });

  it("guards formula-like text like PY cellval", async () => {
    const wb = new ExcelJS.Workbook();
    const { buildWorkbook } = await import("../../scripts/lib/synthetic/workbook");
    const grids = Object.fromEntries(WORKBOOK_SHEETS.map((s) => [s, [["x"]]])) as Parameters<typeof buildWorkbook>[0];
    grids.Accounts = [["Company"], ["=HYPERLINK(\"x\")"], ["-5"]];
    const back = await readWorkbookGrids(Buffer.from(await buildWorkbook(grids).xlsx.writeBuffer()));
    expect(back.Accounts).toEqual([["Company"], ["'=HYPERLINK(\"x\")"], ["-5"]]);
    void wb;
  });
});
