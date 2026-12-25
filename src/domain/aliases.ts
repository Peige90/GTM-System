// Research-file column aliases ported from gtm_merge.py (PY): ALIASES (266),
// ALIAS_IDX (300), norm_header (303), map_headers (307), LLM_HINTS (332),
// guess_llm (337). D12 adds a `last_touch` field the PY table lacks.
// Pure module: no I/O.
import { type Cell, s, stripAccents } from "./normalize";

/** PY ALIASES (266), in PY order: field → normalised header variants. */
export const PY_ALIASES = [
  ["company", ["company", "company name", "account", "account name", "organization", "organisation", "org", "cong ty", "ten cong ty", "business name", "employer", "current company", "company legal name", "brand"]],
  ["website", ["website", "domain", "company website", "company domain", "url", "web", "site", "website url", "company url", "homepage"]],
  ["company_linkedin", ["company linkedin", "company linkedin url", "linkedin company", "linkedin company url", "company li", "linkedin page"]],
  ["country", ["country", "quoc gia", "hq country", "headquarters country", "market", "nuoc", "country region", "company country"]],
  ["city", ["city", "hq city", "thanh pho", "headquarters", "hq", "state", "region city"]],
  ["location", ["location", "hq location", "address", "dia chi", "company location"]],
  ["industry", ["industry", "nganh", "sector", "vertical", "category", "linh vuc", "industry sector"]],
  ["segment", ["segment", "sub segment", "niche"]],
  ["employees", ["employees", "headcount", "employee count", "company size", "size", "no of employees", "number of employees", "staff", "nhan su", "quy mo", "est employee count", "employee size", "team size"]],
  ["revenue", ["revenue", "annual revenue", "doanh thu", "arr"]],
  ["account_type", ["account type", "type", "loai", "company type"]],
  ["business_line", ["business line"]],
  ["priority", ["priority", "tier", "priority tier"]],
  ["fit", ["fit", "fit score", "icp fit", "score", "icp score"]],
  ["signal", ["why now", "signal", "signals", "trigger", "buying signal", "why now signal", "reason", "why", "evidence", "trigger event"]],
  ["angle", ["outreach angle", "angle", "pitch", "hook", "talking point"]],
  ["next", ["next action", "next step", "next steps"]],
  ["full_name", ["full name", "name", "prospect", "prospect name", "contact", "contact name", "person", "nguoi lien he", "ho ten", "ho va ten", "decision maker", "stakeholder", "person name", "lead name"]],
  ["first_name", ["first name", "firstname", "given name"]],
  ["last_name", ["last name", "lastname", "surname", "family name"]],
  ["title", ["title", "job title", "position", "role", "chuc danh", "chuc vu", "designation", "job role"]],
  ["email", ["email", "email address", "work email", "e mail", "business email"]],
  ["phone", ["phone", "mobile", "phone number", "sdt", "so dien thoai", "tel"]],
  ["linkedin", ["linkedin", "linkedin url", "person linkedin", "linkedin profile", "profile", "profile url", "li", "linkedin link", "contact linkedin", "personal linkedin", "prospect linkedin"]],
  ["status", ["status", "trang thai", "stage", "lead status"]],
  ["owner", ["owner", "pic", "owner pic", "contact owner", "bdm", "assigned to"]],
  ["notes", ["notes", "note", "ghi chu", "comment", "comments", "remarks", "summary", "description", "mo ta", "about", "tagline"]],
  ["source", ["source", "nguon", "llm", "tool", "research source", "researched by", "data source"]],
] as const satisfies readonly (readonly [string, readonly string[]])[];

/** D12: Last touch is read from research files (max of current and file value; engine rule in G2). */
export const D12_LAST_TOUCH_ALIASES = ["last touch", "last contacted", "last activity", "last contact date"] as const;

export type AliasField = (typeof PY_ALIASES)[number][0] | "last_touch";

/** The app's alias table: PY ALIASES plus D12. */
export const ALIASES: readonly (readonly [AliasField, readonly string[]])[] = [...PY_ALIASES, ["last_touch", D12_LAST_TOUCH_ALIASES]];

/** PY ALIAS_IDX (300): variant → field; a variant listed twice keeps the last field, like the dict comprehension. */
export function aliasIndex(aliases: readonly (readonly [AliasField, readonly string[]])[]): ReadonlyMap<string, AliasField> {
  const idx = new Map<string, AliasField>();
  for (const [k, al] of aliases) for (const a of al) idx.set(a, k);
  return idx;
}
const ALIAS_IDX = aliasIndex(ALIASES);

/** PY norm_header (303): folded, lowercased, non-alphanumerics → single spaces. */
export function normHeader(h: Cell): string {
  return stripAccents(h)
    .toLowerCase()
    .replace(/[^a-z0-9]/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
}

/**
 * PY map_headers (307): column index → field for the headers that match an alias
 * (first column wins per field). An account-only list's "Name" column becomes
 * company; a lone Location becomes country.
 */
export function mapHeaders(headers: readonly Cell[], idx: ReadonlyMap<string, AliasField> = ALIAS_IDX): Map<number, AliasField> {
  const m = new Map<number, AliasField>();
  const used = new Set<AliasField>();
  headers.forEach((h, i) => {
    const k = idx.get(normHeader(h));
    if (k && !used.has(k)) {
      m.set(i, k);
      used.add(k);
    }
  });
  const fields = new Set(m.values());
  if (!fields.has("company") && fields.has("full_name") && !["title", "email", "linkedin", "first_name"].some((f) => fields.has(f as AliasField))) {
    for (const [i, k] of m) if (k === "full_name") m.set(i, "company");
  }
  const values = new Set(m.values());
  if (values.has("location") && !values.has("country")) {
    for (const [i, k] of m) if (k === "location") m.set(i, "country");
  }
  return m;
}

/** PY LLM_HINTS (332), in PY order. */
export const LLM_HINTS: readonly (readonly [string, string])[] = [
  ["chatgpt", "ChatGPT"], ["gpt", "ChatGPT"], ["openai", "ChatGPT"], ["claude", "Claude"],
  ["gemini", "Gemini"], ["perplexity", "Perplexity"], ["copilot", "Copilot"], ["grok", "Grok"],
  ["apollo", "Apollo"], ["sales nav", "Sales Navigator"], ["salesnav", "Sales Navigator"], ["clay", "Clay"],
  ["vibe", "Vibe Prospecting"],
];

/** PY guess_llm (337): the LLM/tool named in a file name or source cell, else "". */
export function guessLlm(text: Cell): string {
  const t = s(text).toLowerCase();
  for (const [k, v] of LLM_HINTS) if (t.includes(k)) return v;
  return "";
}
