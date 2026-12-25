// M1 aliases.ts + reader.ts. AC-3: the research template's alias-variant
// header (tests/oracle/synthetic/Mau_research_aliases.csv) maps column by column
// to the same fields as the canonical header. P-1 runs the same files through PY.
import { readFileSync } from "node:fs";
import path from "node:path";
import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import { PY_ALIASES, guessLlm, mapHeaders, normHeader } from "@/domain/aliases";
import { isDomainError } from "@/domain/errors";
import { decodeLikePy, fileSuffix, pyCsvRows, readTableRows } from "@/domain/reader";

const SYNTHETIC = path.resolve(import.meta.dirname, "../../oracle/synthetic");
const read = (rel: string) => readFileSync(path.join(SYNTHETIC, rel));

describe("aliases (PY 266-341)", () => {
  it("AC-3: every alias-variant header of the research template maps, to the same field as the canonical header", async () => {
    const [aliasTable] = await readTableRows(read("Mau_research_aliases.csv"), "Mau_research_aliases.csv");
    const [canonical] = await readTableRows(read("Mau_research.csv"), "Mau_research.csv");
    expect(aliasTable!.headers).toHaveLength(17);
    expect([...aliasTable!.mapping.keys()]).toEqual(aliasTable!.headers.map((_, i) => i));
    expect([...aliasTable!.mapping.values()]).toEqual([...canonical!.mapping.values()]);
    // Variants, not canonical names: no alias header equals its field's canonical header.
    aliasTable!.headers.forEach((h, i) => expect(normHeader(h)).not.toBe(normHeader(canonical!.headers[i]!)));
    expect([...aliasTable!.mapping.values()]).toEqual(["company", "website", "country", "city", "industry", "employees", "full_name", "title", "email", "linkedin", "phone", "status", "signal", "angle", "next", "notes", "source"]);
  });

  it("norm_header folds Vietnamese and punctuation", () => {
    expect(normHeader("  Tên Công Ty ")).toBe("ten cong ty");
    expect(normHeader("E-mail")).toBe("e mail");
    expect(normHeader("Họ và tên")).toBe("ho va ten");
  });

  it("map_headers: first column per field; Name → company for account lists; Location → country", () => {
    expect([...mapHeaders(["Name", "Website", "Location"])]).toEqual([[0, "company"], [1, "website"], [2, "country"]]);
    expect([...mapHeaders(["Name", "Email"])]).toEqual([[0, "full_name"], [1, "email"]]);
    expect([...mapHeaders(["Company", "Company Name", "Location", "Country"])]).toEqual([[0, "company"], [2, "location"], [3, "country"]]);
  });

  it("D12: Last touch headers map to last_touch (PY has no such alias)", () => {
    expect(PY_ALIASES.some(([k]) => (k as string) === "last_touch")).toBe(false);
    expect([...mapHeaders(["Company", "Last touch", "Last contacted"])]).toEqual([[0, "company"], [1, "last_touch"]]);
    // Parity cannot see a missing alias (PY has no such field), so pin the PLAN §3.4 D12 list literally.
    for (const h of ["last touch", "last contacted", "last activity", "last contact date"]) {
      expect([...mapHeaders(["Company", h])], h).toEqual([[0, "company"], [1, "last_touch"]]);
    }
  });

  it("guess_llm", () => {
    expect(guessLlm("export_gpt-4o.xlsx")).toBe("ChatGPT");
    expect(guessLlm("Apollo.io")).toBe("Apollo");
    expect(guessLlm("manual")).toBe("");
  });
});

describe("reader (PY read_table_rows 347-373)", () => {
  it("CSV with ';', odd headers and multilingual names", async () => {
    const [t] = await readTableRows(read("inbox/research_semicolon_multilang.csv"), "research_semicolon_multilang.csv");
    expect(t!.sheet).toBe("");
    expect(t!.mapping.get(0)).toBe("company");
    expect(t!.mapping.get(7)).toBe("email");
    expect(t!.body).toHaveLength(6);
    expect(t!.body[0]![0]).toBe("บริษัท สยามโลตัส โลจิสติกส์ จำกัด (มหาชน)");
    expect(t!.body[1]![11]).toBe('Cần "đội ngũ" offshore');
  });

  it("UTF-8 BOM, header after preamble rows, quoted line break dropped like csv over splitlines()", async () => {
    const [t] = await readTableRows(read("inbox/research_bom.csv"), "research_bom.csv");
    expect(t!.headers).toEqual(["Company", "Website", "Country", "Notes", "Employees"]);
    expect(t!.body[0]![3]).toBe("Line oneline two, still notes");
    expect(t!.body[1]![0]).toBe('Acme "Quoted" Ltd');
    expect(t!.body[1]![3]).toBe("abcd"); // text after a closing quote is kept (non-strict csv)
  });

  it("UTF-16 TSV and account lists", async () => {
    const [c] = await readTableRows(read("inbox/contacts_utf16.tsv"), "contacts_utf16.tsv");
    expect([...c!.mapping.values()]).toEqual(["full_name", "email", "linkedin", "title", "company"]);
    expect(c!.body).toHaveLength(3);
    const [a] = await readTableRows(read("inbox/accounts_name_location.csv"), "accounts_name_location.csv");
    expect([...a!.mapping.values()]).toEqual(["company", "country", "website", "industry"]);
  });

  it("decodes like PY: utf-8-sig, utf-16, cp1258, latin-1", () => {
    expect(decodeLikePy(Uint8Array.from([0xef, 0xbb, 0xbf, 0x41]))).toBe("A");
    expect(decodeLikePy(Uint8Array.from([0x41, 0xe9]))).toBe("\ue941"); // even length: utf-16-le
    expect(decodeLikePy(Uint8Array.from([0x41, 0xd0, 0xe0]))).toBe("AĐà"); // cp1258
    expect(decodeLikePy(Uint8Array.from([0x41, 0x81, 0xe9]))).toBe("A\u0081é"); // 0x81 undefined in cp1258: latin-1
  });

  it("csv errors: NUL and fields over 131072 characters", () => {
    expect(() => pyCsvRows(["a\0b"], ",")).toThrow(/NUL/);
    expect(() => pyCsvRows([`${"x".repeat(131_073)}`], ",")).toThrow(/limit/);
    expect(pyCsvRows(["a,b", "", '"x', 'y",z'], ",")).toEqual([["a", "b"], [], ["xy", "z"]]);
  });

  it("xlsx: skips README/Lists/Pivot sheets, finds the header row, keeps cell types, blanks merged cells", async () => {
    const wb = new ExcelJS.Workbook();
    wb.addWorksheet("README").addRow(["Company"]);
    const ws = wb.addWorksheet("Data");
    ws.addRow(["Title"]);
    ws.addRow(["Company", "Employees", "Last touch", "Notes", "Extra"]);
    ws.addRow(["Acme", 250, new Date(Date.UTC(2024, 0, 15)), { richText: [{ text: "a" }, { text: "b" }] }, "x"]);
    ws.mergeCells("D3:E3");
    ws.addRow([]);
    wb.addWorksheet("Lists").addRow(["Company"]);
    const tables = await readTableRows(Buffer.from(await wb.xlsx.writeBuffer()), "inbox.xlsx");
    expect(tables.map((t) => t.sheet)).toEqual(["Data"]);
    expect(tables[0]!.body).toEqual([["Acme", 250, new Date(Date.UTC(2024, 0, 15)), "ab", null]]);
  });

  it("D17: the <dimension> tag does not change what is read (openpyxl drops or pads cells by it)", async () => {
    const table = (name: string) => readTableRows(read(`xlsx/dimension_${name}.xlsx`), "research.xlsx");
    const correct = await table("correct");
    expect(correct[0]!.headers).toEqual(["Company", "Website", "Country", "Employees", "Notes"]);
    expect(correct[0]!.body).toEqual([
      ["Siam Lotus Test", "siamlotus-test.co.th", "Thailand", 250, "first"],
      ["Sao Mai Test", "saomai-test.vn", "Vietnam", 40, null],
      ["Kangaroo Paws Test", "kpanalytics-test.com.au", "Australia", null, "last"],
    ]);
    for (const wrong of ["a1", "a1_c2", "oversized", "missing"]) expect(await table(wrong)).toEqual(correct);
  });

  it("sheet titles ('Listing' is read, 'Hướng dẫn' and '… list' are not) and elapsed-time cells", async () => {
    const tables = await readTableRows(read("xlsx/cell_types.xlsx"), "cell_types.xlsx");
    expect(tables.map((t) => t.sheet)).toEqual(["Research", "Listing"]);
    expect(tables[0]!.body[0]).toEqual(["Float Co", 250, 4, 1000]); // stored as "250.0": D6
    expect(tables[0]!.body[3]).toEqual(["Duration Co", "10:30:00", "1 day, 12:00:00", "2 days, 6:00:00"]);
    expect(tables[0]!.body[4]).toEqual(["Duration Co 2", "0:45:00", "10 days, 0:00:01", "0:00:00"]);
  });

  it("';' wins only with more than twice the other delimiter's count", async () => {
    expect((await readTableRows(Buffer.from("Company;Country;Notes,x\n"), "a.csv"))).toEqual([]);
    expect((await readTableRows(Buffer.from("Company;Country;Notes;City,x\n"), "a.csv"))[0]!.headers).toEqual(["Company", "Country", "Notes", "City,x"]);
  });

  it("a broken workbook is IMPORT_UNREADABLE; suffix picks the branch", async () => {
    await expect(readTableRows(Buffer.from("not a zip"), "x.xlsx")).rejects.toSatisfy((e: unknown) => isDomainError(e, "IMPORT_UNREADABLE"));
    expect(fileSuffix("Inbox/a.b.CSV")).toBe(".csv");
    expect(fileSuffix(".csv")).toBe("");
  });
});
