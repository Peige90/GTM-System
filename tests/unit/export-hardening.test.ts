// Gate G5 review fixes, pure parts: C0 controls stripped (C7), merge-log time
// parsed in APP_TIMEZONE (C4), long cells counted (minor), export body read with
// a byte cap (minor).
import { describe, expect, it } from "vitest";
import { logRunAt } from "../../scripts/lib/migrate-excel-core";
import { stripControl } from "@/domain/text";
import { readCappedBody } from "@/server/export-guard";
import { EXCEL_CELL_MAX, countLongCells } from "@/server/io/xlsx";

describe("C0 control characters (C7)", () => {
  it("strips 0x00-0x08, 0x0B, 0x0C, 0x0E-0x1F; keeps tab, LF, CR and everything else", () => {
    expect(stripControl("a\u0000b\u0007c\u000bd\u000ce\u001ff")).toBe("abcdef");
    expect(stripControl("tab\tlf\ncr\r\u0085\u00a0x")).toBe("tab\tlf\ncr\r\u0085\u00a0x");
    expect(stripControl("plain")).toBe("plain");
    // Repeated calls behave the same (no global-regex state).
    expect([stripControl("\u0001x"), stripControl("\u0001x")]).toEqual(["x", "x"]);
  });
});

describe("merge-log Ngày chạy (C4)", () => {
  it("PY's local 'YYYY-MM-DD HH:MM' is that wall time in APP_TIMEZONE; a bare date is local midnight; a date cell stays", () => {
    expect(logRunAt("2026-11-03 14:25", "Asia/Ho_Chi_Minh")?.toISOString()).toBe("2026-11-03T07:25:00.000Z");
    expect(logRunAt("2026-11-03", "Asia/Ho_Chi_Minh")?.toISOString()).toBe("2026-11-02T17:00:00.000Z");
    const d = new Date("2026-01-02T03:04:00Z");
    expect(logRunAt(d, "Asia/Ho_Chi_Minh")).toBe(d);
    expect(logRunAt("", "Asia/Ho_Chi_Minh")).toBeNull();
  });
});

describe("export details (review minors)", () => {
  it("counts cells over Excel's 32,767 characters", () => {
    expect(countLongCells([{ name: "A", rows: [["x".repeat(EXCEL_CELL_MAX), "y".repeat(EXCEL_CELL_MAX + 1), 5, null]] }])).toBe(1);
  });

  it("reads the body with a running byte cap, whatever Content-Length says", async () => {
    const req = (body: string) => new Request("http://x.test/api/export", { method: "POST", body, headers: { "content-length": "2" } });
    expect(await readCappedBody(req('{"kind":"recovery"}'), 1024)).toBe('{"kind":"recovery"}');
    expect(await readCappedBody(req("x".repeat(2048)), 1024)).toBeNull();
  });
});
