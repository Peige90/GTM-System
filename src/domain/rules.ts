// Derivation rules ported from gtm_merge.py (PY): COUNTRY_MAP (71), TLD (82),
// AU_CITIES (84), country_norm (85), country_from_domain (94), REGION (98),
// IND_RULES (111), industry_norm (131), size_band (138), seniority (154),
// SEG_IND (163), CC2 (167), segment (171), region (179), country_code (232).
// Tables keep PY's order (dict iteration order matters in country_norm and
// industry_norm). Pure module: no I/O.
import { type Cell, pyIntDigits, pyLen, pyRegex, pyStr, pyTitle, s } from "./normalize";

/** PY COUNTRY_MAP (71), in PY order. */
export const COUNTRY_MAP: ReadonlyMap<string, string> = new Map([
  ["au", "Australia"], ["australia", "Australia"], ["sg", "Singapore"],
  ["singapore", "Singapore"], ["hongkong", "Hong Kong"], ["hong kong", "Hong Kong"],
  ["thailand", "Thailand"], ["malaysia", "Malaysia"], ["vietnam", "Vietnam"],
  ["cambodia", "Cambodia"], ["indonesia", "Indonesia"], ["south korea", "South Korea"],
  ["philippines", "Philippines"], ["china", "China"], ["switzerland", "Switzerland"],
  ["taiwan", "Taiwan"], ["fiji", "Fiji"], ["middle east", "Middle East"],
  ["india", "India"], ["saudi arabia", "Saudi Arabia"], ["belgium", "Belgium"],
  ["sweden", "Sweden"], ["germany (global operations)", "Germany"], ["spain", "Spain"],
  ["japan", "Japan"], ["new zealand", "New Zealand"], ["nz", "New Zealand"],
  ["myanmar", "Myanmar"], ["uae", "United Arab Emirates"], ["united arab emirated", "United Arab Emirates"],
  ["united arab emirates", "United Arab Emirates"], ["dubai", "United Arab Emirates"], ["abu dhabi", "United Arab Emirates"],
  ["us", "United States"], ["usa", "United States"], ["united states", "United States"],
  ["uk", "United Kingdom"], ["united kingdom", "United Kingdom"], ["viet nam", "Vietnam"],
  ["ksa", "Saudi Arabia"], ["united kindom", "United Kingdom"], ["england", "United Kingdom"],
  ["the usa", "United States"], ["new york", "United States"], ["czechia", "Czech Republic"],
  ["korea", "South Korea"], ["macau", "Macau"], ["turkiye", "Turkey"],
  ["wellington", "New Zealand"], ["france", "France"], ["germany", "Germany"],
  ["georgia", "Georgia"], ["lahore", "Pakistan"], ["date of status change", ""],
  ["tbd", ""],
]);

/** PY TLD (82), in PY order (first suffix match wins). */
export const TLD: ReadonlyMap<string, string> = new Map([
  [".th", "Thailand"], [".my", "Malaysia"], [".sg", "Singapore"], [".vn", "Vietnam"],
  [".hk", "Hong Kong"], [".au", "Australia"], [".kh", "Cambodia"], [".id", "Indonesia"],
  [".ph", "Philippines"], [".kr", "South Korea"], [".tw", "Taiwan"], [".jp", "Japan"],
  [".nz", "New Zealand"], [".mm", "Myanmar"], [".cn", "China"], [".in", "India"],
]);

/** PY AU_CITIES (84). */
export const AU_CITIES: readonly string[] = [
  "sydney", "melbourne", "brisbane", "perth", "adelaide", "canberra", "nsw", "vic",
  "qld", "hobart", "parramatta", "north sydney", "gold coast", "newcastle",
];

/** PY country_norm (85): free-text country → canonical name; unknown text is title-cased like Python str.title(). */
export function countryNorm(v: Cell): string {
  // PY also does .replace('thaiLand', 'thailand') after .lower(): a no-op.
  const t = s(v).toLowerCase();
  if (!t) return "";
  const exact = COUNTRY_MAP.get(t);
  if (exact !== undefined) return exact;
  if (t.startsWith("france and")) return "France";
  if (AU_CITIES.some((c) => t.includes(c)) || t.includes(", au")) return "Australia";
  for (const [k, val] of COUNTRY_MAP) if (pyLen(k) > 3 && t.includes(k)) return val;
  return pyTitle(s(v));
}

/** PY country_from_domain (94): country from the first matching TLD suffix, else "". */
export function countryFromDomain(d: string): string {
  for (const [k, v] of TLD) if (d.endsWith(k)) return v;
  return "";
}

/** PY REGION (98). */
export const REGION: ReadonlyMap<string, string> = new Map([
  ["Australia", "ANZ"], ["New Zealand", "ANZ"], ["Fiji", "ANZ"], ["Singapore", "SEA"],
  ["Thailand", "SEA"], ["Malaysia", "SEA"], ["Vietnam", "SEA"], ["Cambodia", "SEA"],
  ["Indonesia", "SEA"], ["Philippines", "SEA"], ["Myanmar", "SEA"], ["Hong Kong", "North Asia"],
  ["Taiwan", "North Asia"], ["South Korea", "North Asia"], ["Japan", "North Asia"], ["China", "North Asia"],
  ["India", "South Asia"], ["Saudi Arabia", "Middle East"], ["Middle East", "Middle East"], ["Switzerland", "Europe"],
  ["Belgium", "Europe"], ["Sweden", "Europe"], ["Germany", "Europe"], ["Spain", "Europe"],
  ["France", "Europe"], ["Netherlands", "Europe"], ["United Kingdom", "Europe"], ["Norway", "Europe"],
  ["Denmark", "Europe"], ["Poland", "Europe"], ["Panama", "Americas"], ["United States", "Americas"],
  ["Mexico", "Americas"], ["Chile", "Americas"], ["Brazil", "Americas"], ["Argentina", "Americas"],
  ["Morocco", "Africa"], ["Egypt", "Africa"], ["United Arab Emirates", "Middle East"], ["Sri Lanka", "South Asia"],
  ["Kuwait", "Middle East"], ["Qatar", "Middle East"], ["Bahrain", "Middle East"], ["Oman", "Middle East"],
  ["Israel", "Middle East"], ["Jordan", "Middle East"], ["Turkey", "Europe"], ["Portugal", "Europe"],
  ["Ireland", "Europe"], ["Italy", "Europe"], ["Finland", "Europe"], ["Austria", "Europe"],
  ["Romania", "Europe"], ["Cyprus", "Europe"], ["Estonia", "Europe"], ["Lithuania", "Europe"],
  ["Latvia", "Europe"], ["Czech Republic", "Europe"], ["Hungary", "Europe"], ["Greece", "Europe"],
  ["Serbia", "Europe"], ["Luxembourg", "Europe"], ["Bulgaria", "Europe"], ["Ukraine", "Europe"],
  ["Croatia", "Europe"], ["Slovakia", "Europe"], ["Slovenia", "Europe"], ["Malta", "Europe"],
  ["Canada", "Americas"], ["Colombia", "Americas"], ["Peru", "Americas"], ["South Africa", "Africa"],
  ["Nigeria", "Africa"], ["Kenya", "Africa"], ["Tanzania", "Africa"], ["Mauritius", "Africa"],
  ["Ghana", "Africa"], ["Pakistan", "South Asia"], ["Bangladesh", "South Asia"], ["Nepal", "South Asia"],
  ["Lebanon", "Middle East"], ["Uruguay", "Americas"], ["Guatemala", "Americas"], ["Liechtenstein", "Europe"],
  ["Georgia", "Central Asia"], ["Macau", "North Asia"], ["Venezuela", "Americas"], ["Uzbekistan", "Central Asia"],
  ["Kazakhstan", "Central Asia"], ["Azerbaijan", "Central Asia"], ["Mongolia", "North Asia"],
]);

/** PY IND_RULES (111): [industry, Python regex source], first match wins. */
export const IND_RULES: readonly (readonly [string, string])[] = [
  ["BFSI", String.raw`bfsi`],
  ["Insurance", String.raw`insur|underwrit|claims`],
  ["Fintech & Payments", String.raw`fintech|payment|lending|mortgage|wealth|trading|open banking|bnpl|neobank|kyc|regtech|superannuation|retirement fund|finance broker|financial services|baas|clearing|robo[- ]?advi`],
  ["BFSI", String.raw`bfsi|bank|finance|financial`],
  ["HR Tech", String.raw`\bhr\b|hr ?tech|payroll|workforce|recruit|employment`],
  ["Healthcare & HealthTech", String.raw`health|medic|medtech|pharma|clinic|hospital|aged care|allied`],
  ["Education & EdTech", String.raw`edtech|educat|school|learning|training|university`],
  ["IT Services & Consulting", String.raw`it services|consult|system integrat|\bsi\b|msp|managed service|software engineering|servicenow|microsoft|salesforce|data & ai|data/ai|data consult|analytics consult|cloud|cyber|\bit\b|technology consult|digital agency|digital consult|outsourc|advisory`],
  ["Software & SaaS", String.raw`saas|software|platform|product|ai service|\bai\b`],
  ["Logistics & Transport", String.raw`logistic|transport|freight|shipping|supply chain|fleet|cargo|express`],
  ["Manufacturing", String.raw`manufact|machinery|industrial|engineering services|electronics`],
  ["Retail & Ecommerce", String.raw`retail|ecommerce|e-commerce|consumer|loyalty`],
  ["Energy & Utilities", String.raw`energy|utilit|power|solar|renewable|oil|gas`],
  ["ESG & Sustainability", String.raw`esg|sustainab|carbon|climate`],
  ["Telco & Media", String.raw`communication|telco|telecom|media|advert|marketing`],
  ["Hospitality & F&B", String.raw`hospitality|hotel|food|beverage|restaurant|f&b`],
  ["Government & Non-profit", String.raw`government|ministry|public sector|ymca|non-profit|charity|council`],
  ["Real Estate & Construction", String.raw`real estate|property|construction|infrastructure`],
];
const IND_RES = IND_RULES.map(([name, rx]) => [name, pyRegex(rx)] as const);

/** PY industry_norm (131): first IND_RULES match over the non-empty values joined by " | "; "Other" if none; "" if all empty. */
export function industryNorm(...vals: Cell[]): string {
  const t = vals
    .filter((v) => s(v))
    .map((v) => s(v).toLowerCase())
    .join(" | ");
  if (!t) return "";
  for (const [name, re] of IND_RES) if (re.test(t)) return name;
  return "Other";
}

const DIGITS_RE = pyRegex(String.raw`\d+`, "g");

/** PY size_band (138): employee count text ("51-200", "1k+", "about 30") → size band; "" when no number. */
export function sizeBand(v: Cell): string {
  const t = s(v).toLowerCase().replaceAll(",", "");
  if (!t) return "";
  const nums = (t.match(DIGITS_RE) ?? []).map(pyIntDigits).filter((x) => x < 1_000_000);
  let n: number;
  if (t.includes("+") && nums.length) n = nums[0]!;
  else if (nums.length >= 2) n = (nums[0]! + nums[1]!) / 2;
  else if (nums.length) n = nums[0]!;
  else return "";
  if (t.includes("k") && n < 100) n *= 1000;
  if (n <= 10) return "1-10";
  if (n <= 50) return "11-50";
  if (n <= 200) return "51-200";
  if (n <= 500) return "201-500";
  if (n <= 1000) return "501-1000";
  return "1000+";
}

const C_LEVEL = pyRegex(String.raw`\bc[eotfirpd]o\b|chief|founder|owner|president|managing director|\bmd\b|partner|group ceo|director & ceo`);
const VP_LEVEL = pyRegex(String.raw`\bvp\b|vice president|director|head`);
const MANAGER = pyRegex(String.raw`manager|lead|principal|senior`);

/** D19: "vice president" in any spacing or hyphenation (Vice President, Vice-President, Senior Vice President). */
const VICE_PRESIDENT = pyRegex(String.raw`vice[\s-]*president`);
const VICE_PRESIDENT_ALL = pyRegex(String.raw`vice[\s-]*president`, "g");

/**
 * PY seniority (154): job title → seniority band; "" when empty.
 * D19 (user decision 26/12, PLAN §3.4): PY tests C-level first, and "president"
 * is C-level, so "Vice President" came out C-level / Founder. The app reads a
 * vice president as VP / Director / Head, unless the rest of the title is
 * C-level on its own ("VP & CFO"). `d19: false` is PY's rule (parity only).
 */
export function seniority(title: Cell, opts: { d19?: boolean } = {}): string {
  const t = s(title).toLowerCase();
  if (!t) return "";
  if (opts.d19 !== false && VICE_PRESIDENT.test(t)) return C_LEVEL.test(t.replace(VICE_PRESIDENT_ALL, " ")) ? "C-level / Founder" : "VP / Director / Head";
  if (C_LEVEL.test(t)) return "C-level / Founder";
  if (VP_LEVEL.test(t)) return "VP / Director / Head";
  if (MANAGER.test(t)) return "Manager / Lead";
  return "Individual contributor";
}

/** PY SEG_IND (163): industry → segment prefix. */
export const SEG_IND: ReadonlyMap<string, string> = new Map([
  ["Fintech & Payments", "Fintech"], ["BFSI", "BFSI"], ["Insurance", "Insurance"],
  ["IT Services & Consulting", "IT Services"], ["HR Tech", "HR Tech"], ["Healthcare & HealthTech", "HealthTech"],
  ["Education & EdTech", "EdTech"], ["Software & SaaS", "Software/SaaS"], ["Logistics & Transport", "Logistics"],
  ["Manufacturing", "Manufacturing"], ["Retail & Ecommerce", "Retail/Ecom"], ["Energy & Utilities", "Energy"],
  ["ESG & Sustainability", "ESG"], ["Telco & Media", "Telco/Media"], ["Hospitality & F&B", "Hospitality"],
  ["Government & Non-profit", "Gov/Non-profit"], ["Real Estate & Construction", "Real Estate"], ["Other", "Other"],
]);

/** PY CC2 (167): country → short code used in segments and keys. */
export const CC2: ReadonlyMap<string, string> = new Map([
  ["Australia", "AU"], ["Singapore", "SG"], ["Thailand", "TH"], ["Hong Kong", "HK"],
  ["Malaysia", "MY"], ["Vietnam", "VN"], ["France", "FR"], ["New Zealand", "NZ"],
  ["Indonesia", "ID"], ["Philippines", "PH"], ["United States", "US"], ["United Kingdom", "UK"],
  ["Germany", "DE"], ["Netherlands", "NL"], ["Switzerland", "CH"], ["Japan", "JP"],
  ["South Korea", "KR"], ["China", "CN"], ["India", "IN"], ["Cambodia", "KH"],
  ["Taiwan", "TW"], ["United Arab Emirates", "UAE"], ["Saudi Arabia", "KSA"], ["Canada", "CA"],
  ["Poland", "PL"], ["Sweden", "SE"], ["Spain", "ES"], ["Denmark", "DK"],
  ["Belgium", "BE"], ["Portugal", "PT"], ["Ireland", "IE"], ["Italy", "IT"],
  ["Finland", "FI"], ["Israel", "IL"],
]);

/** Segment prefix when the industry is not in SEG_IND (PY 177). */
export const SEGMENT_UNCLASSIFIED = "Chưa phân loại";

type Fields = Readonly<Record<string, Cell>>;
const has = (a: Fields, k: string) => Object.prototype.hasOwnProperty.call(a, k);
/** Python dict.get(k, default): a present key with None stays None. */
const get = (a: Fields, k: string, d: Cell = null): Cell => (has(a, k) ? a[k] : d);
const truthy = (v: Cell) => !(v === null || v === undefined || v === "" || v === 0 || v === false || Number.isNaN(v));

/** PY segment (171): "<industry segment> <country code>", with ESG / partner / advisor variants. */
export function segment(a: Fields): string {
  const country = get(a, "Country", "");
  const c = typeof country === "string" && CC2.has(country) ? CC2.get(country)! : truthy(country) ? pyStr(country) : "?";
  if (get(a, "Business line") === "ESG") return `ESG ${c}`;
  const at = get(a, "Account type", "");
  // PY calls at.startswith(): a non-string Account type raises there too.
  if (typeof at !== "string") throw new TypeError("Account type must be text");
  const industry = get(a, "Industry");
  if (at.startsWith("Partner") && (industry === "IT Services & Consulting" || industry === "")) return `IT Consulting/SI ${c}`;
  if (at === "Advisor") return `Advisor ${c}`;
  const ind = get(a, "Industry", "");
  const prefix = typeof ind === "string" && SEG_IND.has(ind) ? SEG_IND.get(ind)! : SEGMENT_UNCLASSIFIED;
  return `${prefix} ${c}`;
}

/** PY region (179): country → region; "Other" for an unknown country, "" when empty. */
export function region(c: string): string {
  const r = REGION.get(c);
  if (r !== undefined) return r;
  if (c.includes("United Kingdom")) return "Europe";
  return c ? "Other" : "";
}

/** PY country_code (232): CC2 code (or the country itself), lowercased, spaces removed; "" when empty. */
export function countryCode(c: Cell): string {
  const t = s(c);
  if (!t) return "";
  return (CC2.get(t) ?? t).toLowerCase().replaceAll(" ", "");
}
