// The TypeScript side of P-1: each PY function name of run_engine.py mapped to
// the port in src/domain, returning a Typed value shaped like PY's result.
import { readFileSync } from "node:fs";
import path from "node:path";
import { PY_ALIASES, LLM_HINTS, aliasIndex, guessLlm, mapHeaders, normHeader } from "@/domain/aliases";
import { sequenceRatio } from "@/domain/fuzzy";
import { LEGAL, MULTI_SLD, accountKey, dom, host, liKey, nameNorm, nameTokens, personNorm, prospectKey, rootDomain } from "@/domain/keys";
import { type Cell, num, pyIntDigits, pyRegex, pySplitlines, pyTitle, s, stripAccents, todate } from "@/domain/normalize";
import { GENERIC, HIST_FIELDS_A } from "@/domain/engine/db";
import { ACC_COLS, PRO_COLS } from "@/domain/fields";
import { readTableRows } from "@/domain/reader";
import {
  AU_CITIES,
  CC2,
  COUNTRY_MAP,
  IND_RULES,
  REGION,
  SEG_IND,
  TLD,
  countryCode,
  countryFromDomain,
  countryNorm,
  industryNorm,
  region,
  segment,
  seniority,
  sizeBand,
} from "@/domain/rules";
import { FREE_MAIL, STATUS_RANK, mapStatus } from "@/domain/status";
import { type PathArg, type Typed, T, encode, isoDateTime } from "./typed";

type Rec = Record<string, Cell>;
const str = (v: unknown) => v as string;
const cell = (v: unknown) => v as Cell;
const rec = (v: unknown) => v as Rec;
const dict = (m: ReadonlyMap<unknown, unknown>): Typed => ({ t: "dict", v: [...m].map(([k, x]) => [encode(k), encode(x)]) });
const tuples = (rows: readonly (readonly unknown[])[]): Typed => T.list(rows.map((r) => ({ t: "tuple", v: r.map(encode) })));

const NON_WORD = pyRegex(String.raw`\W`, "g");
const DIGITS = pyRegex(String.raw`\d+`, "g");

const CONSTANTS: Record<string, () => Typed> = {
  STATUS_RANK: () => dict(new Map(Object.entries(STATUS_RANK))),
  FREE_MAIL: () => encode(FREE_MAIL),
  COUNTRY_MAP: () => dict(COUNTRY_MAP),
  TLD: () => dict(TLD),
  AU_CITIES: () => encode(AU_CITIES),
  REGION: () => dict(REGION),
  IND_RULES: () => tuples(IND_RULES),
  SEG_IND: () => dict(SEG_IND),
  CC2: () => dict(CC2),
  MULTI_SLD: () => encode(MULTI_SLD),
  LEGAL: () => T.str(LEGAL),
  ALIASES: () => ({ t: "dict", v: PY_ALIASES.map(([k, al]) => [T.str(k), encode([...al])]) }),
  ALIAS_IDX: () => dict(aliasIndex(PY_ALIASES)),
  LLM_HINTS: () => tuples(LLM_HINTS),
  ACC_COLS: () => encode([...ACC_COLS]),
  PRO_COLS: () => encode([...PRO_COLS]),
  HIST_FIELDS_A: () => ({ t: "tuple", v: HIST_FIELDS_A.map((x) => T.str(x)) }),
  GENERIC: () => encode(GENERIC),
};

/** read_table_rows: [(sheet, headers, mapping, body)] with openpyxl-like cell types. */
async function readRows(arg: PathArg): Promise<Typed> {
  const tables = await readTableRows(readFileSync(arg.path), path.basename(arg.path));
  return T.list(
    tables.map((t) => ({
      t: "tuple",
      v: [T.str(t.sheet), encode(t.headers), dict(t.mapping), T.list(t.body.map((r) => T.list(r.map((c) => (c instanceof Date ? { t: "datetime", v: isoDateTime(c) } : encode(c))))))],
    })),
  );
}

export const PORT: Record<string, (args: unknown[]) => Typed | Promise<Typed>> = {
  s: ([v]) => T.str(s(cell(v))),
  todate: ([v]) => {
    const d = todate(cell(v));
    return d === null ? T.none : T.date(d);
  },
  num: ([v]) => encode(num(cell(v))),
  strip_accents: ([v]) => T.str(stripAccents(cell(v))),
  dom: ([v]) => T.str(dom(cell(v))),
  li_key: ([v]) => T.str(liKey(cell(v))),
  root_domain: ([v]) => T.str(rootDomain(cell(v))),
  host: ([v]) => T.str(host(cell(v))),
  name_tokens: ([v]) => encode(nameTokens(cell(v))),
  name_norm: ([v]) => T.str(nameNorm(cell(v))),
  person_norm: ([v]) => T.str(personNorm(cell(v))),
  account_key: ([a]) => T.str(accountKey(rec(a))),
  prospect_key: ([p, k]) => T.str(prospectKey(rec(p), str(k))),
  country_norm: ([v]) => T.str(countryNorm(cell(v))),
  country_from_domain: ([d]) => T.str(countryFromDomain(str(d))),
  country_code: ([c]) => T.str(countryCode(cell(c))),
  region: ([c]) => T.str(region(str(c))),
  industry_norm: (vals) => T.str(industryNorm(...vals.map(cell))),
  size_band: ([v]) => T.str(sizeBand(cell(v))),
  seniority: ([v]) => T.str(seniority(cell(v))),
  /** PY's rule without D19 (compare.ts proves each D19 case against it). */
  seniority_py_compat: ([v]) => T.str(seniority(cell(v), { d19: false })),
  segment: ([a]) => T.str(segment(rec(a))),
  norm_header: ([h]) => T.str(normHeader(cell(h))),
  map_headers: ([hs]) => dict(mapHeaders(hs as Cell[])),
  guess_llm: ([v]) => T.str(guessLlm(cell(v))),
  map_status: ([v]) => T.str(mapStatus(cell(v))),
  read_table_rows: ([p]) => readRows(p as PathArg),
  sequence_ratio: ([a, b]) => encode(sequenceRatio(str(a), str(b))),
  const: ([name]) => (CONSTANTS[str(name)] ?? (() => T.none))(),
  py_title: ([t]) => T.str(pyTitle(str(t))),
  py_lower: ([t]) => T.str(str(t).toLowerCase()),
  py_sub_nonword: ([t]) => T.str(str(t).replace(NON_WORD, "")),
  py_int_digits: ([t]) => encode((str(t).match(DIGITS) ?? []).map(pyIntDigits)),
  py_splitlines: ([t]) => encode(pySplitlines(str(t))),
};
