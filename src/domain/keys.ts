// Natural keys ported from gtm_merge.py (PY): dom (55), li_key (66), MULTI_SLD
// (189), root_domain (202), LEGAL (214), name_tokens (219), name_norm (228),
// host (238), account_key (244), person_norm (251), prospect_key (255).
// country_code (232) lives in ./rules with CC2. PY ckey (47) is dead code and is
// not ported (D7). Pure module: no I/O.
import { type Cell, pyLen, pyRegex, pySplit, pyStrip, pyStripChars, s, stripAccents } from "./normalize";
import { countryCode } from "./rules";
import { FREE_MAIL } from "./status";

/** A record as PY sees it: a dict of column → cell; a missing column reads as None. */
export type CellRecord = Readonly<Record<string, Cell>>;

/** PY dom (55): host of a URL or the domain of an email; "" for LinkedIn, no dot, or a space. */
export function dom(urlOrEmail: Cell): string {
  let t = s(urlOrEmail).toLowerCase();
  if (!t) return "";
  if (t.includes("@")) t = pyStripChars(t.split("<").at(-1)!.split("@").at(-1)!, " >;,");
  else t = t.replace(/^https?:\/\//, "").split("/")[0]!.split("?")[0]!;
  t = pyStrip(t.replaceAll("www.", ""));
  if (t.includes("linkedin.com") || !t.includes(".") || t.includes(" ")) return "";
  return t;
}

const LI_RE = pyRegex(String.raw`linkedin\.com/in/([^/?#]+)`);
/** PY li_key (66): the slug after linkedin.com/in/, lowercased; "" when absent. */
export function liKey(u: Cell): string {
  const m = LI_RE.exec(s(u).toLowerCase());
  return m ? m[1]! : "";
}

/** PY MULTI_SLD (189): second-level labels under a two-letter TLD (com.au, co.th, …). */
export const MULTI_SLD: ReadonlySet<string> = new Set(["com", "co", "net", "org", "gov", "edu", "ac", "or", "in", "go", "ne", "mil", "biz"]);

/** PY root_domain (202): 'https://www.au.fiserv.com/x' → 'fiserv.com'; 'a@b.com.au' → 'b.com.au'; free mail / LinkedIn → ''. */
export function rootDomain(v: Cell): string {
  let d = dom(v);
  if (!d) return "";
  d = pyStripChars(d.split(":")[0]!, ".");
  if (FREE_MAIL.has(d)) return "";
  const parts = d.split(".");
  if (parts.length <= 2) return d;
  if (pyLen(parts.at(-1)!) === 2 && MULTI_SLD.has(parts.at(-2)!)) return parts.slice(-3).join(".");
  return parts.slice(-2).join(".");
}

/** PY LEGAL (214): legal suffixes and country words removed from company names. */
export const LEGAL =
  String.raw`\b(pty|ltd|limited|inc|incorporated|llc|llp|lp|pte|plc|co|corp|corporation|company|sdn|bhd|berhad|group|holdings?|jsc|` +
  String.raw`gmbh|ag|sa|sas|sarl|srl|spa|bv|nv|kk|tbk|pt|ab|as|asa|oy|aps|public|the|joint stock|cong ty|co phan|tnhh|mtv|` +
  String.raw`asia[- ]pacific|apac|australia|au|sg|singapore|vietnam|viet nam|thailand|malaysia|hong kong|hk|uk|usa|us)\b`;
const LEGAL_RE = pyRegex(LEGAL, "g");
const PARENS_RE = pyRegex(String.raw`\(.*?\)`, "g");

/** PY name_tokens (219): ASCII-folded, lowercased words of a company name without legal words. */
export function nameTokens(name: Cell): string[] {
  let n = stripAccents(name).toLowerCase();
  n = n.replace(PARENS_RE, " ");
  n = n.replaceAll("&", " and ");
  n = n.replace(/[^a-z0-9 ]/gu, " ");
  n = n.replace(LEGAL_RE, " ");
  return pySplit(n);
}

/** PY name_norm (228). */
export function nameNorm(name: Cell): string {
  return nameTokens(name).join("");
}

/** PY host (238): dom() without port and edge dots; "" for free mail. */
export function host(v: Cell): string {
  let d = dom(v);
  d = d ? pyStripChars(d.split(":")[0]!, ".") : "";
  return !d || FREE_MAIL.has(d) ? "" : d;
}

const NON_WORD_RE = pyRegex(String.raw`\W`, "g");
const get = (r: CellRecord, k: string): Cell => (Object.prototype.hasOwnProperty.call(r, k) ? r[k] : null);

/** PY account_key (244): host of Website, else "<name_norm>|<country code or ?>". */
export function accountKey(a: CellRecord): string {
  const d = host(get(a, "Website"));
  if (d) return d;
  const company = get(a, "Company");
  // PY 247 `re.sub(r'\W', '', …)`: Python's \w is Unicode (letters, numbers, "_").
  const n = nameNorm(company) || stripAccents(company).toLowerCase().replace(NON_WORD_RE, "");
  return `${n}|${countryCode(get(a, "Country")) || "?"}`;
}

/** PY person_norm (251): ASCII letters of the folded, lowercased name. */
export function personNorm(n: Cell): string {
  return stripAccents(n).toLowerCase().replace(/[^a-z]/gu, "");
}

/** PY prospect_key (255): "li:<slug>", else the email, else "<person_norm>@<account key>". */
export function prospectKey(p: CellRecord, akey: string): string {
  const li = liKey(get(p, "LinkedIn"));
  if (li) return `li:${li}`;
  const e = s(get(p, "Email")).toLowerCase();
  if (e.includes("@")) return e;
  return `${personNorm(get(p, "Full name"))}@${akey}`;
}
