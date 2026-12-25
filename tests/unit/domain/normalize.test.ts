// M1 normalize.ts: expected values are Python 3.9 results (P-1 checks the same
// functions against the vendored gtm_merge.py in `pnpm parity:functions`).
import { describe, expect, it } from "vitest";
import { sequenceRatio } from "@/domain/fuzzy";
import { num, pyFloatRepr, pyRegex, pySplit, pySplitlines, pyStr, pyStrip, pyTitle, s, stripAccents, todate } from "@/domain/normalize";

describe("s (PY 26)", () => {
  it("trims with Python whitespace and blanks the empty-ish tokens", () => {
    for (const v of [null, undefined, "", "  ", "nan", "NaT", "-", "—", "None", "N/A", "na", "\u00a0", NaN]) expect(s(v)).toBe("");
    expect(s("  Acme \u3000")).toBe("Acme");
    expect(s("\u0085x\u001f")).toBe("x"); // Python whitespace that JS trim() keeps
    expect(s("\ufeffx")).toBe("\ufeffx"); // BOM is not whitespace in Python
    expect(s(new Date(Date.UTC(2024, 1, 29, 23, 0)))).toBe("2024-02-29");
    expect(s(true)).toBe("True");
  });

  it("D6: an integral number prints without .0; other floats like Python repr", () => {
    expect(s(5)).toBe("5");
    expect(s(5.5)).toBe("5.5");
    expect(s(1e16)).toBe("1e+16");
    expect(s(1.5e-7)).toBe("1.5e-07");
    expect(s(Infinity)).toBe("inf");
    expect(pyFloatRepr(0.0001)).toBe("0.0001");
    expect(pyFloatRepr(123456789012345680)).toBe("1.2345678901234568e+17");
    expect(pyFloatRepr(5)).toBe("5.0");
    expect(pyStr(null)).toBe("None");
  });
});

describe("todate (PY 34)", () => {
  it("reads Excel serials, dates and the five text formats", () => {
    expect(todate(45291)).toBe("2023-12-31");
    expect(todate(45291.75)).toBe("2023-12-31");
    expect(todate(45291.99999999999)).toBe("2023-12-31"); // timedelta keeps the microseconds: no carry into the next day
    expect(todate(30000)).toBeNull(); // serial range is open: 30000 < v < 60000
    expect(todate(new Date(Date.UTC(2024, 0, 2, 22)))).toBe("2024-01-02");
    expect(todate("2024-01-02")).toBe("2024-01-02");
    expect(todate("02/01/2024")).toBe("2024-01-02"); // %d/%m/%Y wins over %m/%d/%Y
    expect(todate("12/31/2024")).toBe("2024-12-31");
    expect(todate("2024/1/2")).toBe("2024-01-02");
    expect(todate("2024-01-02T10:00:00")).toBe("2024-01-02"); // first 10 characters only
    expect(todate(" 1/ 2/2024")).toBe("2024-01-02"); // " 2" is not a %m, but %m/%d/%Y accepts it as %d
    expect(todate("๒๐๒๔-01-02")).toBe("2024-01-02"); // %Y is \d\d\d\d: any Unicode digit
    expect(todate("๒๐๒๔-๐๑-๐๒")).toBeNull(); // %m and %d use ASCII ranges
  });

  it("rejects impossible dates and leftovers", () => {
    for (const v of ["29/02/2023", "31/04/2024", "0000-01-01", "2024-01-3x", "20240102", "Jan 2 2024", true, null]) expect(todate(v)).toBeNull();
    expect(todate("29/02/2024")).toBe("2024-02-29");
  });
});

describe("num (PY 192)", () => {
  it("is float(v) when s(v) is not empty, else 0", () => {
    expect(num("5")).toBe(5);
    expect(num(" 1_000 ")).toBe(1000);
    expect(num("1__0")).toBe(0);
    expect(num("١٢٣")).toBe(123);
    expect(num("nan")).toBe(0); // s() blanks it first
    expect(Number.isNaN(num("+nan"))).toBe(true);
    expect(num("inf")).toBe(Infinity);
    expect(num("1,000")).toBe(0);
    expect(num(true)).toBe(1);
    expect(num(new Date())).toBe(0);
  });
});

describe("strip_accents (PY 197)", () => {
  it("folds Vietnamese, đ, compatibility forms; keeps non-combining marks", () => {
    expect(stripAccents("Đặng Thị Ánh đường")).toBe("Dang Thi Anh duong");
    expect(stripAccents("ﬁnance Ｆｕｌｌ x²")).toBe("finance Full x2");
    // Thai: MAI HAN-AKAT (U+0E31) has combining class 0 and stays; SARA U (U+0E38) has class 103 and goes.
    expect(stripAccents("ทัศุ")).toBe("ทัศ");
  });
});

describe("Python string semantics", () => {
  it("str.title(): accented letters, apostrophes, digits, NFD marks", () => {
    expect(pyTitle("việt nam")).toBe("Việt Nam");
    expect(pyTitle("VIỆT NAM")).toBe("Việt Nam");
    expect(pyTitle("o'brien")).toBe("O'Brien");
    expect(pyTitle("côte d'ivoire")).toBe("Côte D'Ivoire");
    expect(pyTitle("1st and 2nd")).toBe("1St And 2Nd");
    expect(pyTitle("e\u0301tude")).toBe("E\u0301Tude"); // a combining mark is not cased
    expect(pyTitle("straße ǆungla ﬁnance")).toBe("Straße ǅungla Finance");
    expect(pyTitle("ΣΑΣ ΟΔΟΣ")).toBe("Σας Οδος"); // final sigma
    expect(pyTitle("აბგ")).toBe("აბგ"); // Georgian titlecase is the letter itself
  });

  it("strip / split / splitlines use Python's whitespace and line breaks", () => {
    expect(pyStrip("\u001c a \u2029")).toBe("a");
    expect(pySplit(" a\u00a0b\u3000 c ")).toEqual(["a", "b", "c"]);
    expect(pySplitlines("a\nb\r\nc\rd\u000be\u0085f\n")).toEqual(["a", "b", "c", "d", "e", "f"]);
    expect(pySplitlines("")).toEqual([]);
  });

  it("re: \\b and \\w are Unicode-aware like Python 3", () => {
    expect(pyRegex(String.raw`\bhr\b`).test("ếhr")).toBe(false);
    expect(pyRegex(String.raw`\bhr\b`).test("hr tech")).toBe(true);
    expect("北京_星河 科技!".replace(pyRegex(String.raw`\W`, "g"), "")).toBe("北京_星河科技");
    expect(pyRegex(".").test("\n")).toBe(false);
    expect(pyRegex(".").test("\u2028")).toBe(true);
  });
});

describe("difflib ratio", () => {
  it("matches SequenceMatcher(None, a, b).ratio()", () => {
    expect(sequenceRatio("", "")).toBe(1);
    expect(sequenceRatio("abc", "")).toBe(0);
    expect(sequenceRatio("siamlotus", "siamlotos")).toBeCloseTo(8 / 9, 15);
    expect(sequenceRatio("abcd", "dcba")).toBe(0.25);
    // autojunk: with len(b) >= 200, "a" is popular in b and cannot seed a match, but the
    // zero-length match at (0, 0) still extends over equal popular elements.
    expect(sequenceRatio("a".repeat(250), `${"a".repeat(240)}b`)).toBe(480 / 491);
  });
});
