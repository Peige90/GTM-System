// M6 export files (gate G5), synthetic values only: the column layout of the
// data export and the recovery file, the formula / CSV injection guard, and
// the file round trip through the import reader (readTableRows → D9).
import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import { isEmptyChangeSet } from "@/domain/changeset";
import { ingestAppExport, isAppExport } from "@/domain/engine/index";
import { ACC_COLS, DEAL_COLS, LOG_COLS, PRO_COLS, PROSPECT_TAGS_COL, REVIEW_COLS, WORKBOOK_SHEETS } from "@/domain/fields";
import { readTableRows } from "@/domain/reader";
import { dataSheets, dataSheetSpecs, dataFileName } from "@/server/io/export";
import { recoveryFileName, recoverySheetSpecs, recoverySheets } from "@/server/io/recovery";
import { FORMULA_LEAD, workbookBytes } from "@/server/io/xlsx";
import { exportModel } from "../support/app-export";
import { acc, pro, snap } from "../support/engine-fixtures";

const PAYLOADS = ["=HYPERLINK(\"http://evil.example\",\"x\")", "+1+2", "-3+4", "@SUM(A1:A2)", "\t=1+1", "\r=1+1", "=cmd|' /C calc'!A0"];

const a1 = acc({ company: "Acme", website: "acme.com", country: "Vietnam", segment: "Direct client", region: "SEA", outcome: "Open", employees_raw: "250", own_last_touch: "2027-01-10", notes: PAYLOADS[0]!, city: PAYLOADS[1]! }, { key: "acme.com", ownStatus: "Target", status: "Meeting", tags: ["T1", "T2"], sources: ["S1"], lastTouch: "2027-02-01", lockedFields: ["own_status"] });
// A finalize fixed point (Segment, Region, Seniority set), so an unedited export re-imports as nothing.
const a2 = acc({ company: "Beta", country: "Singapore", segment: "Direct client", region: "SEA", outcome: "Open", industry: PAYLOADS[2]!, sub_segment: PAYLOADS[3]! }, { key: "beta|sg" });
// CRLF inside a note (a CSV import keeps it): XML parsers turn a raw CR into LF, so the writer emits &#13;.
const a3 = acc({ company: "Gamma", country: "Vietnam", segment: "Direct client", region: "SEA", notes: "line one\r\nline two" }, { key: "gamma|vn" });
const p1 = pro(a1, { full_name: "Lan", email: "lan@acme.com", outcome: "Open", last_touch: "2027-02-01", title: PAYLOADS[4]!, notes: PAYLOADS[5]!, seniority: "Individual contributor" }, { key: "lan@acme.com", status: "Meeting", tags: ["P1"] });
const p2 = pro(a2, { full_name: "Minh", email: "minh@beta.sg", phone: PAYLOADS[6]!, seniority: "Individual contributor" }, { key: "minh@beta.sg" });
const s0 = () => snap({ accounts: [a1, a2, a3], prospects: [p1, p2], accountAliases: [{ aliasKey: "acme|vn", accountId: a1.id }, { aliasKey: "acme-old.com", accountId: a1.id }] });
const history = new Map([[a1.id, ['Website: "acme.io" (Import: x.csv) khác với "acme.com"']], [`p:${p1.id}`, ["raw line"]]]);

async function sheetXml(bytes: Uint8Array): Promise<string[]> {
  const z = await JSZip.loadAsync(bytes);
  return Promise.all(Object.keys(z.files).filter((n) => /^xl\/worksheets\/sheet\d+\.xml$/.test(n)).map((n) => z.file(n)!.async("string")));
}

describe("data export layout (PLAN M6)", () => {
  it("three sheets with exactly the workbook columns, Campaign / List last on Prospects; computed and copied columns", () => {
    const d = dataSheets(exportModel(s0(), { history }));
    expect(d.Accounts[0]).toEqual([...ACC_COLS]);
    expect(d.Prospects[0]).toEqual([...PRO_COLS, PROSPECT_TAGS_COL]);
    expect(d.Deals[0]).toEqual([...DEAL_COLS]);
    const row = (grid: unknown[][], i: number) => Object.fromEntries((grid[0] as string[]).map((h, c) => [h, grid[i]![c]]));
    const acme = row(d.Accounts, 1);
    expect(acme).toMatchObject({ "Account key": "acme.com", Status: "Meeting", "Last touch": new Date("2027-01-10T00:00:00Z"), "Key phụ (đã gộp)": "acme-old.com; acme|vn", "Campaign / List": "T1; T2", "# Prospects": 1, "# Deals": 1, "Deal value USD": 1000, "# Sources": 1, "Employees (raw)": 250 });
    expect(acme["History (dữ liệu khác nhau)"]).toBe('Website: "acme.io" (Import: x.csv) khác với "acme.com"');
    const lan = row(d.Prospects, 1);
    expect(lan).toMatchObject({ "Prospect key": "lan@acme.com", "Account key": "acme.com", Company: "Acme", Country: "Vietnam", Segment: "Direct client", "Business line": "GEM", Status: "Meeting", "History (dữ liệu khác nhau)": "raw line", [PROSPECT_TAGS_COL]: "P1" });
    expect(dataFileName("2027-03-15")).toBe("gtm-export-2027-03-15.xlsx");
  });

  it("a scope keeps only its accounts / prospects and those accounts' deals; # Prospects still counts every prospect", () => {
    const d = dataSheets(exportModel(s0(), { accountIds: new Set([a1.id]), prospectIds: new Set([p1.id]) }));
    expect(d.Accounts.length - 1).toBe(1);
    expect(d.Prospects.length - 1).toBe(1);
    expect(d.Deals.slice(1).map((r) => r[0])).toEqual(["acme.com"]);
  });
});

describe("formula / CSV injection (gate G5)", () => {
  it("cells starting with = + - @ tab or CR are typed strings with the Text format, never formulas; values are unchanged", async () => {
    const grids = dataSheets(exportModel(s0()));
    // Each payload once, plus the account Industry copied onto its prospect's row.
    const risky = [grids.Accounts, grids.Prospects, grids.Deals].flat(2).filter((v) => typeof v === "string" && FORMULA_LEAD.test(v)).length;
    expect(risky).toBe(PAYLOADS.length + 1);
    const bytes = await workbookBytes(dataSheetSpecs(grids), new Date("2027-03-15T00:00:00Z"));
    const xml = await sheetXml(bytes);
    expect(xml.join("")).not.toMatch(/<f[\s>]/);
    const z = await JSZip.loadAsync(bytes);
    const styles = await z.file("xl/styles.xml")!.async("string");
    const shared = await z.file("xl/sharedStrings.xml")!.async("string");
    const textXf = [...styles.matchAll(/<xf [^>]*numFmtId="49"[^>]*>/g)].length;
    expect(textXf).toBeGreaterThan(0);
    // Every payload is a shared string (t="s"), and every cell holding one uses a Text-format style.
    const strings = [...shared.matchAll(/<si><t[^>]*>([\s\S]*?)<\/t><\/si>/g)].map((m) => m[1]!.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/_x000d_/g, "\r").replace(/&#13;/g, "\r").replace(/&#9;/g, "\t"));
    const cellXfs = [...(styles.match(/<cellXfs[^>]*>([\s\S]*?)<\/cellXfs>/)?.[1] ?? "").matchAll(/<xf [^>]*?(?:\/>|>)/g)].map((m) => m[0]);
    let guarded = 0;
    for (const sheet of xml) {
      for (const m of sheet.matchAll(/<c r="([A-Z]+\d+)"([^>]*)><v>(\d+)<\/v><\/c>/g)) {
        const attrs = m[2]!;
        if (!/t="s"/.test(attrs)) continue;
        const value = strings[Number(m[3])]!;
        if (!FORMULA_LEAD.test(value)) continue;
        const style = Number(/s="(\d+)"/.exec(attrs)?.[1] ?? 0);
        expect(cellXfs[style], `${m[1]} ${JSON.stringify(value)}`).toMatch(/numFmtId="49"/);
        guarded++;
      }
    }
    expect(guarded).toBe(risky);
    // Read back exactly as written (no leading apostrophe, unlike PY cellval): the import reader sees the same text.
    const tables = await readTableRows(bytes, "export.xlsx");
    const all = tables.flatMap((t) => t.body.flat()).filter((v): v is string => typeof v === "string");
    for (const p of PAYLOADS) expect(all).toContain(p);
    expect(all).toContain("line one\r\nline two");
  });
});

describe("file round trip through the import reader (D9, AC-12 on a small snapshot)", () => {
  it("export bytes → readTableRows → recognised as an app export → ingestAppExport gives an empty ChangeSet", async () => {
    const bytes = await workbookBytes(dataSheetSpecs(dataSheets(exportModel(s0(), { history }))), new Date());
    const tables = (await readTableRows(bytes, "gtm-export.xlsx")).map((t) => ({ ...t, mapping: new Map(t.mapping) as Map<number, string> }));
    expect(isAppExport(tables)).toBe(true);
    const cs = ingestAppExport(tables, { snapshot: s0(), sourceLabel: "Import: gtm-export.xlsx" });
    expect(isEmptyChangeSet(cs)).toBe(true);
    expect(cs.summary).toMatchObject({ accountsMatched: 3, prospectsMatched: 2, accountsNew: 0, prospectsNew: 0 });
  });
});

describe("recovery file layout (PLAN M6)", () => {
  it("the six sheets DB.__init__ reads, REVIEW_COLS / LOG_COLS, PY's review wording, Sources as two titled blocks", async () => {
    const at = new Date("2026-11-03T02:00:00Z");
    const m = exportModel(s0(), {
      reviews: [
        { entity: "account", decision: "pending", reason: "Tên gần giống", keyA: "acme.com", keyB: "beta|sg", labelA: "Acme", labelB: "Beta", detectedAt: at, decidedAt: null },
        { entity: "prospect", decision: "no", reason: "Cùng tên", keyA: "lan@acme.com", keyB: "minh@beta.sg", labelA: "Lan", labelB: "Minh", detectedAt: at, decidedAt: at },
        { entity: "account", decision: "yes", reason: "Cùng domain", keyA: "acme.com", keyB: "gone|vn", labelA: "Acme", labelB: "Gone", detectedAt: at, decidedAt: at },
      ],
      batches: [{ runAt: at, fileName: "a.csv", llmSource: "Claude", rowsRead: 3, accountsNew: 1, accountsMatched: 2, prospectsNew: 0, prospectsMatched: 1, reviewPairs: 0, rowsSkipped: 0, note: "" }],
      sources: [
        { kind: "source", name: "Clutch", type: "Directory", rowsUsed: "10", trust: "High", link: null, note: null, reason: null },
        { kind: "excluded", name: "old.csv", type: null, rowsUsed: null, trust: null, link: null, note: null, reason: "Trùng" },
      ],
    });
    const r = recoverySheets(m);
    const specs = recoverySheetSpecs(r);
    expect(specs.map((x) => x.name)).toEqual([...WORKBOOK_SHEETS]);
    expect(r["Cần kiểm tra"][0]).toEqual([...REVIEW_COLS]);
    expect(r["Cần kiểm tra"].slice(1).map((x) => [x[0], x[6], x[8]])).toEqual([
      ["Account", null, "Chờ bạn chọn"],
      ["Prospect", "No", "Giữ riêng (03/11/2026)"],
      ["Account", "Yes", "Đã gộp (03/11/2026)"],
    ]);
    expect(r["Lịch sử gộp"][0]).toEqual([...LOG_COLS]);
    expect(r["Lịch sử gộp"][1]![0]).toBe("2026-11-03 09:00");
    expect(r.Sources.map((x) => x[0] ?? null)).toEqual(["Nguồn đã gộp", "Source", "Clutch", null, "Nguồn KHÔNG gộp (và lý do)", "File", "old.csv"]);
    expect(recoveryFileName("2027-03-15")).toBe("gtm-recovery-2027-03-15.xlsx");
    expect(() => recoverySheets({ ...m, accountIds: new Set() })).toThrow(/whole database/);
    const bytes = await workbookBytes(specs, new Date());
    expect((await sheetXml(bytes)).join("")).not.toMatch(/<f[\s>]/);
  });
});
