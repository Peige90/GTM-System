// Source mutations of src/domain that `pnpm parity:mutations` applies one at a
// time (G1 review: keep parity:functions able to see each branch). `find` must
// occur exactly once in the file, so a refactor that moves the code fails loudly.
// `equivalent`: no input can tell the mutant from the port; the reason is the proof.
export type Mutation = { file: string; find: string; replace: string; equivalent?: string };

const m = (file: string, find: string, replace: string, equivalent?: string): Mutation => ({ file, find, replace, ...(equivalent ? { equivalent } : {}) });

/** Regexes written as alternations: every alternative is dropped in turn. */
export const KEYWORD_REGEXES: { file: string; name: string; equivalent?: Record<string, string> }[] = [
  { file: "status.ts", name: "QUALIFIED" },
  { file: "status.ts", name: "MEETING" },
  { file: "status.ts", name: "OUTREACH" },
  { file: "rules.ts", name: "C_LEVEL" },
  { file: "rules.ts", name: "VP_LEVEL", equivalent: { "vice president": "C_LEVEL is tested first and has 'president', in PY too (157-158): 'Vice President' is C-level / Founder" } },
  { file: "rules.ts", name: "MANAGER" },
  { file: "reader.ts", name: "SKIP_SHEET_RE" },
];

const S = "status.ts";
const R = "rules.ts";
const A = "aliases.ts";
const K = "keys.ts";
const N = "normalize.ts";
const F = "fuzzy.ts";
const D = "reader.ts";

export const MUTATIONS: Mutation[] = [
  // map_status: rule order, met\b
  m(S, `if (MEETING.test(t)) return "Meeting";\n  if (OUTREACH.test(t)) return "Outreach";`, `if (OUTREACH.test(t)) return "Outreach";\n  if (MEETING.test(t)) return "Meeting";`),
  m(S, `if (QUALIFIED.test(t)) return "Qualified Lead";\n  if (MEETING.test(t)) return "Meeting";`, `if (MEETING.test(t)) return "Meeting";\n  if (QUALIFIED.test(t)) return "Qualified Lead";`),
  m(S, String.raw`|met\b|`, "|met|"),
  // seniority: c[eotfirpd]o letter by letter, rule order, boundaries
  ...[..."eotfirpd"].map((l) => m(R, String.raw`\bc[eotfirpd]o\b`, String.raw`\bc[${"eotfirpd".replace(l, "")}]o\b`)),
  m(R, String.raw`\bc[eotfirpd]o\b`, String.raw`c[eotfirpd]o`),
  m(R, String.raw`|\bmd\b|`, "|md|"),
  m(R, String.raw`\bvp\b|`, "vp|"),
  m(R, `if (C_LEVEL.test(t)) return "C-level / Founder";\n  if (VP_LEVEL.test(t)) return "VP / Director / Head";`, `if (VP_LEVEL.test(t)) return "VP / Director / Head";\n  if (C_LEVEL.test(t)) return "C-level / Founder";`),
  m(R, `if (VP_LEVEL.test(t)) return "VP / Director / Head";\n  if (MANAGER.test(t)) return "Manager / Lead";`, `if (MANAGER.test(t)) return "Manager / Lead";\n  if (VP_LEVEL.test(t)) return "VP / Director / Head";`),
  // size_band
  m(R, `if (t.includes("+") && nums.length) n = nums[0]!;\n  else if`, `if`),
  m(R, `if (t.includes("k") && n < 100) n *= 1000;`, ``),
  m(R, `n < 100) n *= 1000`, `n <= 100) n *= 1000`),
  m(R, `n < 100) n *= 1000`, `n < 99) n *= 1000`),
  m(R, `n *= 1000`, `n *= 100`),
  m(R, `n <= 10)`, `n < 10)`),
  m(R, `n <= 50)`, `n < 50)`),
  m(R, `n <= 200)`, `n < 200)`),
  m(R, `n <= 500)`, `n < 500)`),
  m(R, `n <= 1000)`, `n < 1000)`),
  m(R, `(nums[0]! + nums[1]!) / 2`, `nums[0]!`),
  m(R, `(nums[0]! + nums[1]!) / 2`, `nums[1]!`),
  m(R, `nums.length >= 2`, `nums.length > 2`),
  m(R, `x < 1_000_000`, `x <= 1_000_000`),
  m(R, `.toLowerCase().replaceAll(",", "")`, `.toLowerCase()`),
  // country_norm / country_code / region / country_from_domain
  m(R, ` || t.includes(", au")`, ``),
  m(R, `if (exact !== undefined) return exact;`, `if (exact) return exact;`),
  m(R, `if (exact !== undefined) return exact;`, ``),
  m(R, `if (t.startsWith("france and")) return "France";`, ``),
  m(R, `t.startsWith("france and")`, `t.includes("france and")`),
  m(R, `pyLen(k) > 3`, `pyLen(k) > 4`),
  m(R, `pyLen(k) > 3`, `pyLen(k) >= 3`),
  m(R, `return pyTitle(s(v));`, `return s(v);`),
  m(R, `return pyTitle(s(v));`, `return pyTitle(t);`),
  m(R, `if (c.includes("United Kingdom")) return "Europe";`, ``),
  m(R, `return c ? "Other" : "";`, `return "Other";`),
  m(R, `(CC2.get(t) ?? t).toLowerCase().replaceAll(" ", "")`, `(CC2.get(t) ?? t).toLowerCase()`),
  m(R, `d.endsWith(k)`, `d.includes(k)`),
  // industry_norm / segment
  m(R, `.join(" | ")`, `.join(" ")`),
  m(R, `.join(" | ")`, `.join("")`),
  m(R, `    .filter((v) => s(v))\n`, ``),
  m(R, `if (re.test(t)) return name;\n  return "Other";`, `if (re.test(t)) return name;\n  return "";`),
  m(R, `if (get(a, "Business line") === "ESG") return \`ESG \${c}\`;`, ``),
  m(R, `at.startsWith("Partner")`, `at === "Partner"`),
  m(R, ` || industry === ""`, ``),
  m(R, `if (at === "Advisor") return \`Advisor \${c}\`;`, ``),
  m(R, `truthy(country) ? pyStr(country) : "?"`, `pyStr(country)`),
  // map_headers / norm_header / guess_llm
  ...["title", "email", "linkedin", "first_name"].map((f) => m(A, `["title", "email", "linkedin", "first_name"].some`, `[${["title", "email", "linkedin", "first_name"].filter((x) => x !== f).map((x) => `"${x}"`).join(", ")}].some`)),
  m(A, `if (!fields.has("company") && fields.has("full_name")`, `if (fields.has("full_name")`),
  m(A, `if (k && !used.has(k))`, `if (k)`),
  m(A, `if (values.has("location") && !values.has("country"))`, `if (values.has("location"))`),
  m(A, `if (k === "location") m.set(i, "country");`, `if (k === "location") m.set(i, "location");`),
  m(A, `for (const [k, v] of LLM_HINTS) if`, `for (const [k, v] of [...LLM_HINTS].reverse()) if`),
  m(A, `    .replace(/\\s+/gu, " ")\n`, ``),
  // keys
  m(K, `t.split("<").at(-1)!`, `t`),
  m(K, `t.split("<").at(-1)!`, `t.split("<")[0]!`),
  m(K, `.split("@").at(-1)!, " >;,")`, `.split("@")[1]!, " >;,")`),
  m(K, `" >;,"`, `" >,"`),
  m(K, `.replace(/^https?:\\/\\//, "")`, `.replace(/^https:\\/\\//, "")`),
  m(K, `.split("/")[0]!.split("?")[0]!`, `.split("/")[0]!`),
  m(K, `t.replaceAll("www.", "")`, `t.replace(/^www\\./, "")`),
  m(K, `t.includes("linkedin.com") || `, ``),
  m(K, ` || t.includes(" "))`, `)`),
  m(K, `if (FREE_MAIL.has(d)) return "";\n`, ``),
  m(K, `return !d || FREE_MAIL.has(d) ? "" : d;`, `return d;`),
  m(K, `pyLen(parts.at(-1)!) === 2 && `, ``),
  m(K, ` && MULTI_SLD.has(parts.at(-2)!)`, ``),
  m(K, `if (parts.length <= 2) return d;`, `if (parts.length <= 3) return d;`),
  m(K, `n = n.replace(PARENS_RE, " ");`, ``),
  m(K, `n = n.replaceAll("&", " and ");`, ``),
  m(K, String.raw`pyRegex(String.raw${"`"}\W${"`"}, "g")`, String.raw`/\W/g`),
  m(K, `|| "?"}`, `}`),
  m(K, `if (e.includes("@")) return e;`, `if (e) return e;`),
  m(K, `accountKey(a: CellRecord): string {\n  const d = host(get(a, "Website"));`, `accountKey(a: CellRecord): string {\n  const d = rootDomain(get(a, "Website"));`),
  m(K, `if (li) return \`li:\${li}\`;`, ``),
  m(K, `linkedin\\.com/in/([^/?#]+)`, `linkedin\\.com/in/([^/?]+)`),
  // normalize
  m(N, `v > 30000 && v < 60000`, `v >= 30000 && v < 60000`),
  m(N, `v > 30000 && v < 60000`, `v > 30000 && v <= 60000`),
  m(N, `pySlice(s(v), 0, 10)`, `s(v)`),
  m(N, `"%Y-%m-%d", "%d/%m/%Y", "%d-%m-%Y", "%m/%d/%Y"`, `"%Y-%m-%d", "%m/%d/%Y", "%d/%m/%Y", "%d-%m-%Y"`),
  m(N, `if (!m || m[0].length !== t.length) return null;`, `if (!m) return null;`),
  m(N, `leap ? 29 : 28`, `29`),
  m(N, `(y % 100 !== 0 || y % 400 === 0)`, `true`),
  m(N, `.replace(/đ/g, "d")`, ``),
  m(N, `normalize("NFKD")`, `normalize("NFD")`),
  m(N, `if (!hasCombiningClass(c)) out += c;`, `if (!/\\p{M}/u.test(c)) out += c;`),
  m(N, `"none", "n/a", "na", `, `"none", "n/a", `),
  m(N, `(finalSigma(cps, i) ? "\\u03c2" : "\\u03c3")`, `"\\u03c3"`),
  m(N, `TITLE_EXCEPTIONS[c] ?? c.toUpperCase()`, `c.toUpperCase()`),
  m(N, `Math.abs(v) < 1e16`, `Math.abs(v) < 1e21`),
  m(N, `if (typeof v === "boolean") return v ? 1 : 0;`, `if (typeof v === "boolean") return 0;`),
  // difflib
  m(F, `B.length >= 200`, `B.length > 200`),
  m(F, `B.length >= 200`, `B.length >= 198`),
  m(F, `Math.floor(B.length / 100) + 1`, `Math.floor(B.length / 100)`),
  m(F, `if (j < blo) continue;`, ``),
  m(F, `if (j >= bhi) break;`, ``),
  m(F, `if (k > bestsize)`, `if (k >= bestsize)`),
  m(F, `    while (besti > alo && bestj > blo && A[besti - 1] === B[bestj - 1]) {\n      besti--;\n      bestj--;\n      bestsize++;\n    }\n`, ``),
  m(F, `    while (besti + bestsize < ahi && bestj + bestsize < bhi && A[besti + bestsize] === B[bestj + bestsize]) bestsize++;\n`, ``),
  m(F, `if (alo < i && blo < j) queue`, `if (false) queue`),
  // reader
  m(D, `count(text, delim) * 2`, `count(text, delim)`),
  m(D, `count(text, ";") > count(text, delim) * 2`, `count(text, ";") >= count(text, delim) * 2`),
  m(D, `suffix === ".tsv" || `, ``),
  m(D, `count(text, "\\t") > count(text, ",")`, `count(text, "\\t") >= count(text, ",")`),
  m(D, `[".csv", ".tsv", ".txt"]`, `[".csv", ".tsv"]`),
  m(D, `base.slice(i).toLowerCase()`, `base.slice(i)`),
  m(D, `raw.length % 2 === 0`, `raw.length > 0`, "TextDecoder(fatal) also rejects a trailing odd byte, as Python's codec does"),
  m(D, `be ? "utf-16be" : "utf-16le"`, `"utf-16le"`),
  m(D, `decodeSingleByte(raw, CP1258_HIGH) ?? `, ``),
  m(D, `if (c === "\\uffff") return null;`, ``),
  m(D, `field.length >= FIELD_LIMIT`, `field.length > FIELD_LIMIT`),
  m(D, `if (c === "\\0") throw`, `if (c === "\\u0001") throw`),
  // csv state machine
  m(D, `if (c === '"') state = QUOTE_IN_QUOTED_FIELD;`, `if (c === '"') state = IN_FIELD;`),
  m(D, `if (field.length !== 0 || state === IN_QUOTED_FIELD) {`, `if (false) {`),
  m(D, `if (c === EOL) return;\n        if (c === '"')`, `if (c === EOL) { add("\\n"); return; }\n        if (c === '"')`),
  m(D, `        if (c === EOL) return;\n        state = START_FIELD;`, `        state = START_FIELD;`, "a blank line becomes [''] instead of []: no header either way, and the body drops rows without text"),
  m(N, `/\\r\\n|[\\n\\r\\u000b`, `/\\r\\n|[\\n\\r`),
  m(D, `Math.min(grid.length, 15)`, `Math.min(grid.length, 14)`),
  m(D, `Math.min(grid.length, 15)`, `Math.min(grid.length, 16)`),
  m(D, `(fields.has("email") || fields.has("linkedin"))`, `fields.has("email")`),
  m(D, `(fields.has("email") || fields.has("linkedin"))`, `fields.has("linkedin")`),
  m(D, `(fields.has("full_name") && (fields.has("email") || fields.has("linkedin")))`, `fields.has("full_name")`),
  m(D, `.filter((r) => r.some((x) => s(x)))`, ``),
  m(D, "lists?$", "lists?"),
  m(D, "lists?$", "lists$"),
  m(D, `SKIP_SHEET_RE.test(normHeader(ws.name))`, `SKIP_SHEET_RE.test(ws.name.toLowerCase())`),
  m(D, `!cell || cell.type === ExcelJS.ValueType.Merge`, `!cell`),
  m(D, `Math.abs(days) === 1 ? "" : "s"`, `"s"`),
  m(D, `if (cell.value instanceof Date && DURATION_RE`, `if (false && DURATION_RE`),
];
