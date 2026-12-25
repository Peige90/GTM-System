// Cell normalisation ported from gtm_merge.py (PY): s (26), todate (34),
// num (192), strip_accents (197), plus the Python string semantics those
// functions and the other ports rely on (str.strip/split/splitlines/title,
// `re` with Unicode \b \d \s \w, int() of Unicode digits). Python 3.9 is the
// oracle (Unicode 13.0.0); fixtures stay within Unicode 13 (PLAN M1).
// Pure module: no I/O. Strings are handled by code point, like Python.
import type { IsoDate } from "./time";

/** A cell as read from xlsx/csv: openpyxl gives str/int/float/bool/datetime/None. */
export type Cell = string | number | boolean | Date | null | undefined;

/** Characters for which Python str.isspace() is true (also `\s` in `re` and str.split()). */
const PY_WS_CHARS = "\t\n\u000b\u000c\r\u001c\u001d\u001e\u001f \u0085\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000";
const PY_WS = new Set(PY_WS_CHARS);
const escapeClass = (chars: string) => [...chars].map((c) => `\\u{${c.codePointAt(0)!.toString(16)}}`).join("");
const WS_CLASS = escapeClass(PY_WS_CHARS);
/** Python `\w` on str: str.isalnum() or "_" (letters and numbers; marks excluded). */
const WORD_CLASS = "\\p{L}\\p{N}_";

/**
 * Compiles a Python `re` pattern (as written in PY) into a JS RegExp with Python's
 * str semantics: `\b \w \W \d \D \s \S` are Unicode-aware like Python 3 and `.`
 * does not match "\n" only. The `u` flag is always set.
 */
export function pyRegex(source: string, flags = ""): RegExp {
  let out = "";
  let inClass = false;
  for (let i = 0; i < source.length; i++) {
    const c = source[i]!;
    if (c === "\\") {
      const n = source[i + 1]!;
      i++;
      const expand: Record<string, [string, string]> = {
        // [outside a class, inside a class]
        d: ["\\p{Nd}", "\\p{Nd}"],
        w: [`[${WORD_CLASS}]`, WORD_CLASS],
        s: [`[${WS_CLASS}]`, WS_CLASS],
        D: ["\\P{Nd}", ""],
        W: [`[^${WORD_CLASS}]`, ""],
        S: [`[^${WS_CLASS}]`, ""],
      };
      if (n === "b" && !inClass) out += `(?:(?<=[${WORD_CLASS}])(?![${WORD_CLASS}])|(?<![${WORD_CLASS}])(?=[${WORD_CLASS}]))`;
      else if (expand[n] && (!inClass || expand[n][1])) out += expand[n][inClass ? 1 : 0];
      else out += `\\${n}`;
      continue;
    }
    if (inClass) {
      if (c === "]") inClass = false;
      out += c;
      continue;
    }
    if (c === "[") {
      inClass = true;
      out += c;
      if (source[i + 1] === "^") out += source[++i];
      if (source[i + 1] === "]") out += `\\${source[++i]}`;
      continue;
    }
    out += c === "." ? "[^\\n]" : c;
  }
  return new RegExp(out, `${flags}u`);
}

/** Python str.strip() with no argument. */
export function pyStrip(t: string): string {
  const cps = [...t];
  let a = 0;
  let b = cps.length;
  while (a < b && PY_WS.has(cps[a]!)) a++;
  while (b > a && PY_WS.has(cps[b - 1]!)) b--;
  return cps.slice(a, b).join("");
}

/** Python str.strip(chars). */
export function pyStripChars(t: string, chars: string): string {
  const set = new Set(chars);
  const cps = [...t];
  let a = 0;
  let b = cps.length;
  while (a < b && set.has(cps[a]!)) a++;
  while (b > a && set.has(cps[b - 1]!)) b--;
  return cps.slice(a, b).join("");
}

/** Python str.split() with no argument: runs of whitespace, no empty parts. */
export function pySplit(t: string): string[] {
  const out: string[] = [];
  let cur = "";
  for (const c of t) {
    if (PY_WS.has(c)) {
      if (cur) out.push(cur);
      cur = "";
    } else cur += c;
  }
  if (cur) out.push(cur);
  return out;
}

/** Python str.splitlines() (no keepends). */
export function pySplitlines(t: string): string[] {
  if (t === "") return [];
  const parts = t.split(/\r\n|[\n\r\u000b\u000c\u001c\u001d\u001e\u0085\u2028\u2029]/);
  if (parts[parts.length - 1] === "") parts.pop();
  return parts;
}

/** Python `len()` and slicing count code points. */
export const pyLen = (t: string): number => [...t].length;
export const pySlice = (t: string, start: number, end?: number): string => [...t].slice(start, end).join("");

// Unicode 13 (Python 3.9) vs the newer Unicode in Node's ICU, found by the
// exhaustive P-1 sweep: ʕ (U+0295) was cased; ჼ (U+10FC) and ꭩ (U+AB69) were not.
const CASED_13 = new Set(["\u0295"]);
const NOT_CASED_13 = new Set(["\u10fc", "\uab69"]);
const isCased = (c: string) => CASED_13.has(c) || (!NOT_CASED_13.has(c) && /\p{Cased}/u.test(c));
const isCaseIgnorable = (c: string) => /\p{Case_Ignorable}/u.test(c);

/** Unicode titlecase mappings that differ from the uppercase mapping (UnicodeData + SpecialCasing, Unicode 13). */
const TITLE_EXCEPTIONS: Record<string, string> = {
  "\u01c4": "\u01c5", "\u01c5": "\u01c5", "\u01c6": "\u01c5",
  "\u01c7": "\u01c8", "\u01c8": "\u01c8", "\u01c9": "\u01c8",
  "\u01ca": "\u01cb", "\u01cb": "\u01cb", "\u01cc": "\u01cb",
  "\u01f1": "\u01f2", "\u01f2": "\u01f2", "\u01f3": "\u01f2",
  "\u00df": "Ss",
  "\ufb00": "Ff", "\ufb01": "Fi", "\ufb02": "Fl", "\ufb03": "Ffi", "\ufb04": "Ffl", "\ufb05": "St", "\ufb06": "St",
  "\u0587": "\u0535\u0582", "\ufb13": "\u0544\u0576", "\ufb14": "\u0544\u0565", "\ufb15": "\u0544\u056b", "\ufb16": "\u054e\u0576", "\ufb17": "\u0544\u056d",
  "\u1fb2": "\u1fba\u0345", "\u1fb4": "\u0386\u0345", "\u1fc2": "\u1fca\u0345", "\u1fc4": "\u0389\u0345", "\u1ff2": "\u1ffa\u0345", "\u1ff4": "\u038f\u0345",
  "\u1fb7": "\u0391\u0342\u0345", "\u1fc7": "\u0397\u0342\u0345", "\u1ff7": "\u03a9\u0342\u0345",
  // No case mapping yet in Unicode 13 (uppercase added in Unicode 16).
  "\u019b": "\u019b", "\u0264": "\u0264",
  "\u1fb3": "\u1fbc", "\u1fbc": "\u1fbc", "\u1fc3": "\u1fcc", "\u1fcc": "\u1fcc", "\u1ff3": "\u1ffc", "\u1ffc": "\u1ffc",
};
// Greek with ypogegrammeni: U+1F80..1FAF titlecase to U+1F88.. (the "capital with prosgegrammeni" forms).
for (let cp = 0x1f80; cp <= 0x1faf; cp++) TITLE_EXCEPTIONS[String.fromCodePoint(cp)] = String.fromCodePoint(cp | 0x08);
// Georgian Mkhedruli: uppercase is Mtavruli (Unicode 11+), titlecase is the letter itself.
for (const [a, b] of [[0x10d0, 0x10fa], [0x10fd, 0x10ff]] as const) {
  for (let cp = a; cp <= b; cp++) TITLE_EXCEPTIONS[String.fromCodePoint(cp)] = String.fromCodePoint(cp);
}

/** CPython handle_capital_sigma: final sigma when preceded by a cased letter and not followed by one (case-ignorables skipped). */
function finalSigma(cps: string[], i: number): boolean {
  let j = i - 1;
  while (j >= 0 && isCaseIgnorable(cps[j]!)) j--;
  if (!(j >= 0 && isCased(cps[j]!))) return false;
  j = i + 1;
  while (j < cps.length && isCaseIgnorable(cps[j]!)) j++;
  return j === cps.length || !isCased(cps[j]!);
}

/**
 * Python str.title() (CPython do_title): a character is lowercased when the
 * previous *original* character is cased, otherwise titlecased. So "o'brien" →
 * "O'Brien", "1st" → "1St", and in NFD text a letter after a combining mark is
 * titlecased again (marks are not cased).
 */
export function pyTitle(t: string): string {
  const cps = [...t];
  let out = "";
  let prevCased = false;
  for (let i = 0; i < cps.length; i++) {
    const c = cps[i]!;
    if (prevCased) out += c === "\u03a3" ? (finalSigma(cps, i) ? "\u03c2" : "\u03c3") : c.toLowerCase();
    else out += TITLE_EXCEPTIONS[c] ?? c.toUpperCase();
    prevCased = isCased(c);
  }
  return out;
}

/** Value of one Unicode decimal digit (Nd comes in runs of ten starting at zero). */
function digitValue(c: string): number {
  const cp = c.codePointAt(0)!;
  if (cp >= 0x30 && cp <= 0x39) return cp - 0x30;
  let start = cp;
  while (/\p{Nd}/u.test(String.fromCodePoint(start - 1))) start--;
  return (cp - start) % 10;
}

/** Python int() of a run of Unicode decimal digits (as matched by `\d+`), optionally with surrounding whitespace. */
export function pyIntDigits(t: string): number {
  return Number(
    [...pyStrip(t)]
      .map((c) => String(digitValue(c)))
      .join(""),
  );
}

/** Python repr() of a float (shortest round-trip digits; exponent when exp < -4 or >= 16). */
export function pyFloatRepr(n: number): string {
  if (Number.isNaN(n)) return "nan";
  if (n === Infinity) return "inf";
  if (n === -Infinity) return "-inf";
  if (n === 0) return Object.is(n, -0) ? "-0.0" : "0.0";
  const [mant, expStr] = n.toExponential().split("e") as [string, string];
  const neg = mant.startsWith("-");
  const digits = mant.replace("-", "").replace(".", "");
  const exp = Number(expStr);
  let body: string;
  if (exp >= -4 && exp < 16) {
    if (exp >= 0) {
      const int = digits.slice(0, exp + 1).padEnd(exp + 1, "0");
      body = `${int}.${digits.slice(exp + 1) || "0"}`;
    } else body = `0.${"0".repeat(-exp - 1)}${digits}`;
  } else {
    body = `${digits[0]}${digits.length > 1 ? `.${digits.slice(1)}` : ""}e${exp < 0 ? "-" : "+"}${String(Math.abs(exp)).padStart(2, "0")}`;
  }
  return neg ? `-${body}` : body;
}

const pad = (n: number, w: number) => String(n).padStart(w, "0");
/** UTC calendar date of a Date as YYYY-MM-DD (exceljs gives naive Excel datetimes as UTC). */
const isoDateUtc = (d: Date): IsoDate => `${pad(d.getUTCFullYear(), 4)}-${pad(d.getUTCMonth() + 1, 2)}-${pad(d.getUTCDate(), 2)}`;

/**
 * Python str() of a cell. Numbers: an integer value prints without ".0" (D6:
 * openpyxl gives int for integer cells; JS cannot tell 5 from 5.0); other
 * numbers print like Python's float repr.
 */
export function pyStr(v: Cell): string {
  if (v === null || v === undefined) return "None";
  if (typeof v === "string") return v;
  if (typeof v === "boolean") return v ? "True" : "False";
  if (typeof v === "number") return Number.isInteger(v) && Math.abs(v) < 1e16 ? String(v) : pyFloatRepr(v);
  const iso = v.toISOString();
  const us = v.getUTCMilliseconds();
  return `${isoDateUtc(v)} ${iso.slice(11, 19)}${us ? `.${pad(us * 1000, 6)}` : ""}`;
}

const EMPTY_TOKENS = new Set(["nan", "nat", "-", "—", "none", "n/a", "na", "\u00a0"]);

/** PY s (26): cell → trimmed text; empty-ish tokens ("nan", "-", "N/A", …) → "". */
export function s(v: Cell): string {
  if (v === null || v === undefined) return "";
  if (typeof v === "number" && Number.isNaN(v)) return "";
  if (v instanceof Date) return isoDateUtc(v);
  const t = pyStrip(pyStr(v));
  return EMPTY_TOKENS.has(t.toLowerCase()) ? "" : t;
}

const ND = "\\p{Nd}";
/** CPython _strptime regexes for %d, %m, %Y (`\d` is any Unicode decimal digit). */
const STRPTIME: Record<string, string> = {
  d: `(3[01]|[12]${ND}|0[1-9]|[1-9]| [1-9])`,
  m: "(1[0-2]|0[1-9]|[1-9])",
  Y: `(${ND}${ND}${ND}${ND})`,
};
/** PY todate formats (41), in order. */
const DATE_FORMATS = ["%Y-%m-%d", "%d/%m/%Y", "%d-%m-%Y", "%m/%d/%Y", "%Y/%m/%d"].map((fmt) => {
  const order: string[] = [];
  const src = fmt.replace(/%([dmY])/g, (_, k: string) => {
    order.push(k);
    return STRPTIME[k]!;
  });
  return { re: new RegExp(`^${src.replace(/\//g, "\\/")}`, "iu"), order };
});

function isValidDate(y: number, m: number, d: number): boolean {
  if (y < 1 || y > 9999 || m < 1 || m > 12 || d < 1) return false;
  const leap = y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0);
  return d <= [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1]!;
}

/** datetime.strptime(t, fmt).date() for one PY format, or null (ValueError). */
function strptimeDate(t: string, f: (typeof DATE_FORMATS)[number]): IsoDate | null {
  const m = f.re.exec(t);
  // Python matches the pattern once, then rejects leftover text ("unconverted data remains").
  if (!m || m[0].length !== t.length) return null;
  const v: Record<string, number> = {};
  f.order.forEach((k, i) => (v[k] = pyIntDigits(m[i + 1]!)));
  const y = v.Y!;
  const mo = v.m!;
  const d = v.d!;
  if (!isValidDate(y, mo, d)) return null;
  return `${pad(y, 4)}-${pad(mo, 2)}-${pad(d, 2)}`;
}

const DAY_MS = 86_400_000;
const EXCEL_EPOCH_MS = Date.UTC(1899, 11, 30);

/** datetime(1899, 12, 30) + timedelta(days=v), date part; rounding like CPython's timedelta (to the microsecond, half to even). */
function excelSerialDate(v: number): IsoDate {
  const days = Math.trunc(v);
  const fracUs = (v - days) * 86_400_000_000;
  const whole = Math.trunc(fracUs);
  const left = fracUs - whole;
  const up = left > 0.5 || (left === 0.5 && whole % 2 === 1) ? 1 : 0;
  const carry = whole + up >= 86_400_000_000 ? 1 : 0;
  return isoDateUtc(new Date(EXCEL_EPOCH_MS + (days + carry) * DAY_MS));
}

/** PY todate (34): date cell, Excel serial (30000 < v < 60000) or text in one of five formats → YYYY-MM-DD, else null. */
export function todate(v: Cell): IsoDate | null {
  if (v === null || v === undefined || s(v) === "") return null;
  if (v instanceof Date) return isoDateUtc(v);
  if (typeof v === "number" && v > 30000 && v < 60000) return excelSerialDate(v);
  const t = pySlice(s(v), 0, 10);
  for (const f of DATE_FORMATS) {
    const d = strptimeDate(t, f);
    if (d) return d;
  }
  return null;
}

const DIGITS = "\\p{Nd}+(?:_\\p{Nd}+)*";
const PY_FLOAT_RE = new RegExp(`^[+-]?(?:(?:${DIGITS}(?:\\.(?:${DIGITS})?)?|\\.${DIGITS})(?:[eE][+-]?${DIGITS})?|inf|infinity|nan)$`, "iu");

/** Python float(str): Unicode digits and spaces, underscores between digits, inf/nan; null when float() raises. */
export function pyFloat(text: string): number | null {
  const t = pyStrip(text);
  if (!PY_FLOAT_RE.test(t)) return null;
  const ascii = [...t].map((c) => (/\p{Nd}/u.test(c) ? String(digitValue(c)) : c)).join("").replace(/_/g, "").toLowerCase();
  const sign = ascii.startsWith("-") ? -1 : 1;
  const bare = ascii.replace(/^[+-]/, "");
  if (bare === "inf" || bare === "infinity") return sign * Infinity;
  if (bare === "nan") return NaN;
  return Number(ascii);
}

/** PY num (192): float(v) when s(v) is not empty, else 0; 0 when float() fails. */
export function num(v: Cell): number {
  if (s(v) === "") return 0;
  if (typeof v === "number") return v;
  if (typeof v === "boolean") return v ? 1 : 0;
  if (v instanceof Date || v === null || v === undefined) return 0;
  return pyFloat(v) ?? 0;
}

const cccCache = new Map<string, boolean>();
/** unicodedata.combining(c) != 0: canonical combining class is not zero. */
function hasCombiningClass(c: string): boolean {
  if (!/\p{M}/u.test(c)) return false;
  let r = cccCache.get(c);
  if (r === undefined) {
    // U+0345 has class 240, the highest in use: NFD reorders any mark with 0 < class < 240 in front of it.
    r = c === "\u0345" || `\u0345${c}`.normalize("NFD") !== `\u0345${c}`;
    cccCache.set(c, r);
  }
  return r;
}

/** PY strip_accents (197): đ/Đ → d/D, NFKD, drop characters with a non-zero combining class. */
export function stripAccents(t: Cell): string {
  const text = s(t).replace(/đ/g, "d").replace(/Đ/g, "D");
  let out = "";
  for (const c of text.normalize("NFKD")) if (!hasCombiningClass(c)) out += c;
  return out;
}
