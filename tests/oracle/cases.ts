// P-1 cases: hand-picked edge cases, seeded fuzz and exhaustive Unicode sweeps
// (characters assigned in Unicode 13, as reported by the Python oracle). All
// inputs are synthetic; nothing here comes from customer files.
import { writeFileSync } from "node:fs";
import path from "node:path";
import ExcelJS from "exceljs";
import { PY_ALIASES, D12_LAST_TOUCH_ALIASES } from "@/domain/aliases";
import { AU_CITIES, COUNTRY_MAP, IND_RULES, TLD } from "@/domain/rules";
import { hasIntegralFloat } from "./compare";
import { type Case, type Typed, T } from "./typed";

export const ORACLE_DIR = import.meta.dirname;
const SYNTHETIC = path.join(ORACLE_DIR, "synthetic");

/** Deterministic PRNG (mulberry32). */
function rng(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (n: number) => Math.floor(next() * n);
  const pick = <X>(xs: readonly X[]): X => xs[int(xs.length)]!;
  return { next, int, pick };
}
type Rng = ReturnType<typeof rng>;

const ALPHABET = [
  ..."abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789",
  ..."      -.,;:/@&()'\"_+#?<>|!%*=[]{}~`$^",
  ..."àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđĐ",
  ..."ÀÁẠẢÃÂẦẤẬẨẪĂẰẮẶẲẴÈÉẸẺẼÊỀẾỆỂỄÌÍỊỈĨÒÓỌỎÕÔỒỐỘỔỖƠỜỚỢỞỠÙÚỤỦŨƯỪỨỰỬỮỲÝỴỶỸ",
  "\u0300", "\u0301", "\u0302", "\u0303", "\u0306", "\u0309", "\u031b", "\u0323", "\u0345",
  ..."บริษัทจำกัดมหาชนไทยกรุงเทพ๑๒๓", ..."有限公司北京上海科技集团股份", ..."株式会社トヨタソニーひらがなカタカナ", ..."주식회사테스트",
  ..."ΣσςΑΒΓΔάΐ", ..."ßẞÄÖÜİıŉǰ", ..."ﬁﬂﬀﬃ", ..."ＡＢＣ１２３", ..."²³¹½Ⅻⅳ", ..."٠١٢٣०१२", ..."ǅǆǄǈ", ..."ᾀᾳᾼ", ..."აბგ",
  "\u00a0", "\u2003", "\u3000", "\u200b", "\ufeff", "\u0085", "\t", "\n", "\r", "\u2028", "\u000b", "\u001c",
  ..."—–’‘“”€", "\u{1d400}", "\u{1f600}",
];

function randomText(r: Rng, max = 16, alphabet: readonly string[] = ALPHABET): string {
  let out = "";
  const n = r.int(max + 1);
  for (let i = 0; i < n; i++) out += r.pick(alphabet);
  return out;
}

const WORDS = ["acme", "siam", "lotus", "sao", "mai", "kangaroo", "harbour", "data", "global", "tech", "pay", "bank", "insure", "health", "it", "ai", "si", "hr"];
const LEGAL_WORDS = ["Pty Ltd", "Co., Ltd.", "JSC", "Pte. Ltd.", "GmbH", "Sdn Bhd", "PT", "Tbk", "Inc.", "LLC", "Holdings", "Group", "Asia-Pacific", "Công ty TNHH", "Cổ phần", "(Thailand)", "& Co", "The"];
const TLDS = ["com", "com.au", "co.th", "com.sg", "vn", "com.vn", "co.uk", "net", "org", "co.jp", "io", "in", "gov.au", "ac.th", "my", "hk"];
const FREE = ["gmail.com", "yahoo.com", "hotmail.co.th", "qq.com", "163.com", "outlook.com", "yahoo.com.sg", "proton.me"];

function companyName(r: Rng): string {
  const parts = [r.pick(WORDS), r.pick(WORDS)].map((w) => (r.int(2) ? w[0]!.toUpperCase() + w.slice(1) : w.toUpperCase()));
  if (r.int(3)) parts.push(r.pick(LEGAL_WORDS));
  if (!r.int(4)) parts.unshift(r.pick(LEGAL_WORDS));
  if (!r.int(5)) parts.push(randomText(r, 6));
  return parts.join(r.pick([" ", "  ", " & ", "-", ", "]));
}

function urlish(r: Rng): string {
  const d = `${r.pick(["", "www.", "WWW.", "au.", "mail."])}${r.pick(WORDS)}${r.pick(["", "-", "."])}${r.pick(WORDS)}.${r.pick(TLDS)}`;
  switch (r.int(9)) {
    case 0:
      return `https://${d}/${randomText(r, 6)}?x=1`;
    case 1:
      return `http://${d}:8080/path`;
    case 2:
      return `${r.pick(WORDS)}.${r.int(2) ? "test" : "x"}@${r.int(3) ? d : r.pick(FREE)}`;
    case 3:
      return `"${companyName(r)}" <${r.pick(WORDS)}@${d}>;`;
    case 4:
      return `https://www.linkedin.com/in/${r.pick(WORDS)}-${r.int(100)}/${r.int(2) ? "?trk=a" : ""}`;
    case 5:
      return `linkedin.com/company/${r.pick(WORDS)}`;
    case 6:
      return ` ${d}. `;
    case 7:
      return randomText(r, 12);
    default:
      return d;
  }
}

const COUNTRY_KEYS = [...COUNTRY_MAP.keys()];
function countryText(r: Rng): string {
  switch (r.int(6)) {
    case 0:
      return r.pick(COUNTRY_KEYS).toUpperCase();
    case 1:
      return ` ${r.pick(COUNTRY_KEYS)} `;
    case 2:
      return `${r.pick(AU_CITIES)}, ${r.pick(["NSW", "VIC", "au"])}`;
    case 3:
      return `Head office: ${r.pick(COUNTRY_KEYS)} (regional)`;
    case 4:
      return randomText(r, 14);
    default:
      return r.pick(["việt nam", "o'brien land", "côte d'ivoire", "south-east asia", "ÉTATS-UNIS", "ελλάδα", "straße", "ǆungla", "tbd", "France and Belgium", "1st district"]);
  }
}

const IND_WORDS = IND_RULES.flatMap(([, rx]) => rx.replace(/\\b/g, "").split("|")).map((w) => w.replace(/\[- \]\?/, "-").replace(/ \?/, " "));
const TITLES = ["CEO", "cto", "Chief Data Officer", "Founder & CEO", "VP Sales", "Head of IT", "Director", "Senior Engineer", "Lead Dev", "md", "Managing Director", "Partner", "Analyst", "c.e.o", "Giám đốc", "vp-eng", "ceo/founder", "Coo", "principal", "owner"];
const STATUS_WORDS = ["Qualified", "opportunity", "deal won", "Proposal", "meeting booked", "Call scheduled", "demo", "met", "metric", "catchup", "catch up", "Contacted", "sent email", "replied", "InMail", "follow-up", "touch base", "new", "cold", "SQL", "closed lost", ""];
const SIZE_TEXT = ["11-50", "51 - 200", "1,001-5,000", "10k+", "5k", "~30", "about 250 staff", "1000+", "500", "2", "0", "12345678", "k", "+", "١٢ employees", "๕๐", "50-100k", "200+ (est.)", "n/a", "1.5k"];
const LLM_TEXT = ["ChatGPT", "gpt-4o", "OpenAI", "claude", "Gemini 2", "perplexity", "Copilot", "grok", "Apollo.io", "Sales Navigator", "salesnav", "Clay", "vibe prospecting", "manual", ""];

const ALIAS_VARIANTS = [...PY_ALIASES.flatMap(([, al]) => [...al]), ...D12_LAST_TOUCH_ALIASES];
function headerText(r: Rng): string {
  const a = r.pick(ALIAS_VARIANTS);
  switch (r.int(5)) {
    case 0:
      return a.toUpperCase();
    case 1:
      return ` ${a.replace(/ /g, r.pick(["_", "-", "  ", " / ", "."]))} `;
    case 2:
      return `${a}${r.pick([":", " *", " (optional)", "?"])}`;
    case 3:
      return randomText(r, 10);
    default:
      return a.replace(/a/g, "á").replace(/o/g, "ô");
  }
}

function dateText(r: Rng): string {
  const y = r.pick(["2024", "1999", "0000", "2023", "２０２４", "๒๕๖๗", "99"]);
  const m = r.pick(["1", "01", "12", "13", "00", "1๒", " 2"]);
  const d = r.pick(["1", "01", "29", "30", "31", "32", " 5", "3x"]);
  const sep = r.pick(["-", "/", "."]);
  const order = r.int(3);
  const core = order === 0 ? [y, m, d].join(sep) : order === 1 ? [d, m, y].join(sep) : [m, d, y].join(sep);
  return r.pick(["", " ", "x"]) === "x" ? `${core}T10:00:00` : `${core}${r.pick(["", " 10:30", "Z", "  "])}`;
}

function numberText(r: Rng): string {
  const digits = () => String(r.int(100000));
  switch (r.int(8)) {
    case 0:
      return `${r.pick(["", "+", "-", " "])}${digits()}${r.pick(["", ".", ".5", "e3", "E-2", "_000"])}`;
    case 1:
      return `${digits()}_${digits()}`;
    case 2:
      return r.pick(["inf", "-Infinity", "nan", "+nan", "NaN", "1__0", "_1", "1_", ".5", "5.", ".", "e5", "1e", "١٢٣", "１２", "1 000", "0x10", "\u00a05\u2003", "12abc"]);
    case 3:
      return `$${digits()}`;
    default:
      return `${digits()}.${r.int(1000)}`;
  }
}

function fuzzCell(r: Rng): Typed {
  switch (r.int(10)) {
    case 0:
      return T.none;
    case 1:
      return T.int(r.int(200000) - 1000);
    case 2:
      return T.float(Math.round(r.next() * 1e6) / 100 + 0.25);
    case 3:
      return T.float(30000 + r.next() * 30000);
    case 4:
      return T.bool(r.int(2) === 1);
    case 5:
      return T.date(`20${String(r.int(30)).padStart(2, "0")}-0${1 + r.int(9)}-1${r.int(9)}`);
    case 6:
      return T.str(dateText(r));
    case 7:
      return T.str(numberText(r));
    default:
      return T.str(randomText(r));
  }
}

/** Reader inputs are never tagged D6: compare.ts counts their float cells instead. */
const c = (fn: string, ...args: Typed[]): Case => (hasIntegralFloat(args) ? { fn, args, dev: "D6" } : { fn, args });
const S = T.str;

/** Hand-picked cases: PY edge behaviour that the fuzz may not reach. */
function handCases(): Case[] {
  const out: Case[] = [];
  for (const name of ["STATUS_RANK", "FREE_MAIL", "COUNTRY_MAP", "TLD", "AU_CITIES", "REGION", "IND_RULES", "SEG_IND", "CC2", "MULTI_SLD", "LEGAL", "ALIASES", "ALIAS_IDX", "LLM_HINTS", "ACC_COLS", "PRO_COLS", "HIST_FIELDS_A", "GENERIC"]) out.push(c("const", S(name)));
  // s: empty-ish tokens, Python whitespace, numbers (D6 for integral floats), dates, bools.
  for (const v of ["", " ", "nan", "NaN", "NaT", "-", "—", "None", "n/a", "N/A", "na", "\u00a0", " x ", "\u3000x\u2003", "\ufeffx\ufeff", "\u200bx", "\u0085x\u001f", "\u180ex"]) out.push(c("s", S(v)));
  for (const v of [T.none, T.float(NaN), T.float(Infinity), T.float(-Infinity), T.int(5), T.int(-12), T.int(0), T.float(5.5), T.float(0.1), T.float(1e16), T.float(1.5e-7), T.float(123456789.125), T.float(1e-4), T.float(-0.0001), T.bool(true), T.bool(false), T.date("2024-02-29"), T.datetime("2024-03-01T23:59:59"), T.date("0999-01-01")]) out.push(c("s", v));
  // D6: the float's ".0" also changes what the derived functions read (size band, keys).
  for (const v of [5, -3, 1, 30000, 45291, 0]) out.push(c("s", T.float(v)));
  for (const v of [250, 1000, 10, 11, 7, 100, 50, 201, 5000]) out.push(c("size_band", T.float(v)), c("size_band", T.int(v)));
  out.push(
    c("account_key", T.dict({ Company: T.float(7) })),
    c("account_key", T.dict({ Company: T.int(7) })),
    c("account_key", T.dict({ Company: S("Acme"), Country: T.float(84) })),
    c("prospect_key", T.dict({ Email: T.float(5) }), S("acme.com")),
    c("name_norm", T.float(360)),
    c("country_norm", T.float(84)),
    c("country_code", T.float(84)),
    c("industry_norm", T.float(12)),
    c("norm_header", T.float(2024)),
    c("strip_accents", T.float(3)),
    c("map_headers", T.list([S("Company"), T.float(2024)])),
  );
  // todate: serials (incl. fractions and the rounding edge), every format, Unicode digits, invalid dates.
  for (const v of [30000, 30001, 45291, 45291.5, 45291.999999999, 45291.99999999999, 59999.9, 60000, 29999, 0.5, -45291]) out.push(c("todate", T.float(v)), c("todate", T.int(Math.trunc(v))));
  for (const v of ["2024-01-02", "02/01/2024", "02-01-2024", "12/31/2024", "2024/1/2", "2024-1-2", "2024-01-02T10:00:00", "2024-01-02 10:00", "29/02/2023", "29/02/2024", "29/02/1900", "29/02/2000", "31/04/2024", "0000-01-01", "13/13/2024", " 1/ 2/2024", "1/ 2/2024", "2024-01-3x", "๒๐๒๔-๐๑-๐๒", "２０２４-01-02", "2024-1๒-01", "20240102", "Jan 2 2024", "", "nan"]) out.push(c("todate", S(v)));
  out.push(c("todate", T.date("2024-02-29")), c("todate", T.datetime("2024-02-29T23:00:00")), c("todate", T.bool(true)), c("todate", T.none));
  // num
  for (const v of ["5", " 5 ", "5.5", "-1e3", "1_000", "1__0", "inf", "+nan", "nan", "", "abc", "١٢٣", "１２.５", "\u00a07\u2003", ".5", "5.", "0x10", "1,000"]) out.push(c("num", S(v)));
  for (const v of [T.int(3), T.float(2.5), T.float(NaN), T.float(Infinity), T.bool(true), T.none, T.date("2024-01-01")]) out.push(c("num", v));
  // strip_accents / title / lower probes on tricky letters.
  for (const v of ["Đặng Thị Ánh", "đường", "ﬁnance", "Ｆｕｌｌ", "x²", "Ǆ", "ŉ", "İstanbul", "Σ", "ΣΑΣ", "ὈΔΥΣΣΕΎΣ", "Ⅻ", "ﷺ", "e\u0301\u0301", "a\u0345", "ไทย", "日本"]) out.push(c("strip_accents", S(v)));
  for (const v of ["o'brien", "côte d'ivoire", "việt nam", "VIỆT NAM", "e\u0301tude", "1st and 2nd", "ǆungla", "ǅ", "straße", "ﬁnance", "ᾳ test", "ᾀ", "ΣΑΣ ΟΔΟΣ", "aΣ b", "aΣ\u0301", "Σa", "a.Σ.", "ŉ", "ǰ", "ΐ", "ⓐⓑ", "ⅰⅱ", "ꭰ", "აბგ", "ǈx", "ﬓ", "և", "hello-world_foo bar", "ΑΣ'Σ", "x\u0345y"]) out.push(c("py_title", S(v)), c("country_norm", S(v)));
  for (const v of ["ΣΑΣ ΟΔΟΣ", "İI", "ẞ", "Ǆǅ", "ΑΣ'Σ", "ΑΣ\u0301", "Σ\u0301Α"]) out.push(c("py_lower", S(v)));
  // keys
  for (const v of ["https://www.au.fiserv.com/x", "a@b.com.au", "Name <x@sub.example.co.th>;", "www.siam.co.th:443", ".example.com.", "linkedin.com/company/x", "nodot", "has space.com", "http://www.www.foo.com", "HTTPS://Foo.COM/a?b", "x@gmail.com", "x@mail.gmail.com", "foo.co", "a.b.c.d.co.uk", "a.b.c.d.go.th", "a.b.com.xyz", "a.in.th", "ｆｏｏ.com", "x@y@z.com", "a@b.com <x", "a@b.com <c@d.com>", "a@b.com<x.com", "x@mail.co;", "foo.com?x=1.2/y", "foo.com?q", "http://foo.com", "ftp://foo.com", "foo.com.", "a.b.com.au.", "a.b.co", "a.b.xx.th", "a.com.info", "x@linkedin.com", "a.b.gmail.com", "gmail.com:25", "", "@", "a@.", "https://"]) {
    out.push(c("dom", S(v)), c("root_domain", S(v)), c("host", S(v)));
  }
  for (const v of ["https://www.linkedin.com/in/Minh-Tran/", "linkedin.com/in/a?x", "https://jp.linkedin.com/in/yuki#top", "LINKEDIN.COM/IN/ABC", "linkedin.com/company/x", "linkedin.com/in/", "x linkedin.com/in/b c"]) out.push(c("li_key", S(v)));
  for (const v of ["Công ty TNHH Sao Mai (Việt Nam)", "Siam Lotus Co., Ltd.", "The Acme Group Holdings Pty Ltd", "AT&T", "Asia-Pacific Data", "株式会社サクラ", "บริษัท สยาม จำกัด", "Harbour & Co (SG) Pte. Ltd.", "Joint Stock Company ABC", "(only parens)", "a(b)c(d", "Ünïcödé GmbH", "  ", "Co Co Co"]) {
    out.push(c("name_tokens", S(v)), c("name_norm", S(v)), c("person_norm", S(v)));
    out.push(c("account_key", T.dict({ Company: S(v), Country: S("Thailand") })), c("account_key", T.dict({ Company: S(v) })));
  }
  out.push(
    c("account_key", T.dict({ Website: S("https://www.siam.co.th/x"), Company: S("Siam") })),
    c("account_key", T.dict({ Website: S("x@gmail.com"), Company: S("株式会社サクラ"), Country: S("Japan") })),
    c("account_key", T.dict({ Company: S("北京_星河 科技"), Country: S("Middle Earth") })),
    c("account_key", T.dict({ Company: T.none, Country: T.none })),
    c("account_key", T.dict({})),
    c("prospect_key", T.dict({ LinkedIn: S("https://www.linkedin.com/in/abc/"), Email: S("a@b.com") }), S("acme.com")),
    c("prospect_key", T.dict({ Email: S(" A@B.COM ") }), S("acme.com")),
    c("prospect_key", T.dict({ "Full name": S("Trần Thị Minh") }), S("saomai|vn")),
    c("prospect_key", T.dict({}), S("x")),
  );
  // rules
  for (const v of ["Vietnam", "VN", "Hà Nội, Việt Nam", "Sydney NSW", "north sydney", "Brisbane, au", "France and Belgium", "united states of america", "New York, USA", "Germany (Global Operations)", "the usa", "Date of status change", "tbd", "Middle East & Africa", "kenya", "MEXICO CITY", "o'higgins", "", T.int(5)].map((v) => (typeof v === "string" ? S(v) : v))) out.push(c("country_norm", v));
  for (const v of ["Darwin, AU", "uk", "usa east", "Fiji Islands", "nz north", "ẞtest", "the france and co", "belgium, france and spain", "France and Belgium", "HANOI", "viet nam (south)", "tbd later", "tbd"]) out.push(c("country_norm", S(v)));
  for (const v of ["siam.co.th", "x.com.au", "a.in", "foo.com", "", "x.th.com", "y.vn"]) out.push(c("country_from_domain", S(v)));
  for (const v of ["Vietnam", "United States", "Narnia", "", "New Zealand", "United Arab Emirates"]) out.push(c("country_code", S(v)));
  out.push(c("country_code", T.none));
  for (const v of ["Australia", "United Kingdom of GB", "Narnia", "", "Mongolia"]) out.push(c("region", S(v)));
  for (const args of [["Fintech", ""], ["", ""], ["IT services & cloud"], ["hr tech"], ["ếhr", "x"], ["chairman"], ["ai-first"], ["thai bank"], ["Robo-advisory"], ["robo advice"], ["it"], ["ít"], ["unknown thing"], ["Healthcare", "Insurance"], ["open", "banking"], ["", "banking"], ["data", "consulting"]]) out.push(c("industry_norm", ...args.map(S)));
  out.push(c("industry_norm"), c("industry_norm", T.none, T.int(5)));
  for (const v of [...SIZE_TEXT, "1000-5000+", "+1000 to 5000", "100k", "99k", "10", "11", "50", "51", "200", "201", "225", "501", "1001", "10-11", "50-51", "100-400", "1-2-900", "999999", "1000000", "1000000 or 20", "5+", "+", "1.000", "12 k"]) out.push(c("size_band", S(v)));
  out.push(c("size_band", T.int(250)), c("size_band", T.float(1500.5)));
  for (const v of [...TITLES, "", "ếceo", "cfo-elect", "headhunter", "Teamlead", "CIO", "CRO", "CPO", "CDO", "COO", "CTO", "CFO", "CEO", "CXO", "CSO", "Vice President", "SVP", "President", "Chairman", "Founders", "Co-owner", "Partnerships Manager", "Managing Directors",
    "Group CEOs", "Director & CEOs", "MD", "MDs", "VP", "VPs", "Directorate", "Headmaster", "Product Manager", "Tech Lead", "Principal", "Senior", "Chief of Staff", "Sales Director", "Senior Director", "Lead Partner", "Manager, Office of the President", "Vice President", "Senior Vice President", "Vice-President of Sales", "Vice President & CFO", "President"]) out.push(c("seniority", S(v)));
  for (const a of [
    { Country: "Vietnam", Industry: "Fintech & Payments", "Account type": "Direct client", "Business line": "GEM" },
    { Country: "Narnia", Industry: "", "Account type": "Partner (Consultancy/SI)" },
    { Country: "", Industry: "Other", "Account type": "Advisor" },
    { Country: "Thailand", "Business line": "ESG", "Account type": "Direct client" },
    { Industry: "Made up", "Account type": "" },
    { "Account type": "Partner", Industry: "IT Services & Consulting" },
  ]) out.push(c("segment", T.dict(Object.fromEntries(Object.entries(a).map(([k, v]) => [k, S(v)])))));
  out.push(c("segment", T.dict({ Country: T.none, "Account type": S("x") })), c("segment", T.dict({ "Account type": T.none })), c("segment", T.dict({})));
  // aliases / status
  for (const v of ["  Tên Công Ty ", "E-mail", "Họ và tên", "LinkedIn Profile URL", "Company_Name", "WEBSITE", "Last touch", "Last contacted", "Ghi chú", "Số điện thoại", "#", "Unnamed: 3", ""]) out.push(c("norm_header", S(v)));
  // Every keyword of map_status alone, and every pair (order of the three rules).
  const words = ["qualif", "opportun", "deal", "proposal", "negotiat", "won", "closed", "sql", "meet", "call", "demo", "met", "discovery", "catchup", "catch up", "outreach", "contact", "sent", "connect", "repl", "email", "messag", "inmail", "touch", "follow"];
  for (const a of words) {
    out.push(c("map_status", S(a)));
    for (const b of words) if (a !== b) out.push(c("map_status", S(`${a} / ${b}`)));
  }
  for (const v of ["follow-up call", "Follow up", "metrics", "metà", "met.", "Negotiation", "Wonder", "catch  up", "disconnected", "Lost"]) out.push(c("map_status", S(v)));
  const header = (h: string[]) => c("map_headers", T.list(h.map(S)));
  out.push(
    header(["Name", "Website", "Location"]),
    header(["Name", "Email"]),
    header(["Name", "First name"]),
    header(["Name", "Title"]),
    header(["Name", "LinkedIn"]),
    header(["Name", "Last name"]),
    header(["Name", "Phone", "Country"]),
    header(["Name", "Company"]),
    header(["Prospect", "Name", "Contact"]),
    header(["Company", "Brand", "Email", "Work email", "Email address"]),
    header(["City", "HQ", "Location", "Address"]),
    header(["Location", "Name"]),
    header(["Country", "Location", "Market"]),
    header(["Company", "Company Name", "Location", "Country"]),
    header(["Location", "HQ Location"]),
    header(["Full name", "Title", "Last touch", "Last activity", "Company"]),
    header([]),
    header(["", "nan", "#"]),
  );
  // Two hints in one text: LLM_HINTS order decides, not position.
  for (const v of ["vibe claude", "clay via gemini", "grok then copilot", "perplexity+openai", "apollo clay", "salesnav apollo", "sales nav clay", "gemini claude", "gpt claude"]) out.push(c("guess_llm", S(v)));
  for (const v of LLM_TEXT) out.push(c("guess_llm", S(v)));
  for (const v of STATUS_WORDS) out.push(c("map_status", S(v)));
  // difflib ratio: autojunk only for len(b) >= 200.
  const long = "ab".repeat(120) + "xyz";
  // Shifted by one character, so only seeded matches count: popular elements exist from 200 on, not at 199.
  const shifted = `z${"ab".repeat(60)}`;
  for (const b of ["ab".repeat(100), `${"ab".repeat(99)}a`, "ab".repeat(99)]) out.push(c("sequence_ratio", S(shifted), S(b)));
  // Exactly 3 occurrences in 200 characters (limit 200 // 100 + 1 = 3) is not popular; 4 is.
  out.push(c("sequence_ratio", S("zqrqrqr"), S(`${"ab".repeat(97)}qrqrqr`)), c("sequence_ratio", S("zqrqrqrqr"), S(`${"ab".repeat(96)}qrqrqrqr`)));
  for (const [a, b] of [["", ""], ["abc", ""], ["siamlotus", "siamlotos"], ["acmedata", "acmedatas"], ["abcd", "dcba"], [long, long.slice(5)], [long.slice(3), long], ["a".repeat(250), "a".repeat(240) + "b"], ["日本語テキスト", "日本語テキト"], ["aaaaaxyz", `${"a".repeat(210)}xyz`], ["ab".repeat(60), "ab".repeat(99)], ["ab".repeat(60), "ab".repeat(100)], ["xabcabc", "abcxabc"], ["qabcdq", "abcdqabcd"], ["a1b2c3".repeat(5), "abc123".repeat(5)]]) {
    out.push(c("sequence_ratio", S(a), S(b)));
  }
  for (const v of ["a\nb\r\nc\rd\u000be\u000cf\u001cg\u001dh\u001ei\u0085j\u2028k\u2029l", "x\n", "\n\n", "", "a\u001fb"]) out.push(c("py_splitlines", S(v)));
  return out;
}

const FUZZ_FNS: [string, (r: Rng) => Typed[]][] = [
  ["s", (r) => [fuzzCell(r)]],
  ["todate", (r) => [r.int(2) ? S(dateText(r)) : fuzzCell(r)]],
  ["num", (r) => [r.int(3) ? S(numberText(r)) : fuzzCell(r)]],
  ["strip_accents", (r) => [S(randomText(r, 24))]],
  ["dom", (r) => [S(urlish(r))]],
  ["li_key", (r) => [S(urlish(r))]],
  ["root_domain", (r) => [S(urlish(r))]],
  ["host", (r) => [S(urlish(r))]],
  ["name_tokens", (r) => [S(r.int(2) ? companyName(r) : randomText(r, 24))]],
  ["name_norm", (r) => [S(companyName(r))]],
  ["person_norm", (r) => [S(randomText(r, 20))]],
  ["account_key", (r) => [T.dict({ Website: r.int(2) ? S(urlish(r)) : T.none, Company: S(r.int(3) ? companyName(r) : randomText(r, 12)), Country: S(r.int(2) ? countryText(r) : "") })]],
  ["prospect_key", (r) => [T.dict({ LinkedIn: S(r.int(2) ? urlish(r) : ""), Email: S(r.int(2) ? urlish(r) : ""), "Full name": S(randomText(r, 14)) }), S(r.pick(WORDS))]],
  ["country_norm", (r) => [S(countryText(r))]],
  ["country_from_domain", (r) => [S(`${r.pick(WORDS)}${r.pick([...TLD.keys(), ".com", ".co", ".in.th", ""])}`)]],
  ["country_code", (r) => [S(r.int(2) ? countryText(r) : r.pick(["Vietnam", "United Arab Emirates", "Hong Kong"]))]],
  ["region", (r) => [S(r.int(2) ? countryText(r) : "United Kingdom & Ireland")]],
  ["industry_norm", (r) => [S(`${r.pick(IND_WORDS)}${r.pick(["", " x", "ế"])}`), S(r.int(2) ? randomText(r, 8) : r.pick(IND_WORDS))]],
  ["size_band", (r) => [r.int(4) ? S(r.int(2) ? r.pick(SIZE_TEXT) : numberText(r)) : r.pick([T.int, T.float])(r.int(1500))]],
  ["seniority", (r) => [S(`${r.pick(["", "ế", "x", "Senior "])}${r.pick(TITLES)}${r.pick(["", "s", " of IT", "-"])}`)]],
  ["segment", (r) => [T.dict({ Country: S(r.int(2) ? r.pick(["Vietnam", "Australia", "Narnia", ""]) : countryText(r)), Industry: S(r.pick(["Fintech & Payments", "IT Services & Consulting", "", "Other", "Zzz"])), "Account type": S(r.pick(["Direct client", "Partner", "Partner (Consultancy/SI)", "Advisor", ""])), "Business line": S(r.pick(["GEM", "ESG", ""])) })]],
  ["norm_header", (r) => [S(headerText(r))]],
  ["map_headers", (r) => [T.list(Array.from({ length: r.int(8) }, () => S(headerText(r))))]],
  ["guess_llm", (r) => [S(`${randomText(r, 4)}${r.pick(LLM_TEXT)}${randomText(r, 4)}`)]],
  ["map_status", (r) => [S(`${randomText(r, 3)}${r.pick(STATUS_WORDS)}${r.pick(["", "ed", " ế", "x"])}`)]],
  ["sequence_ratio", (r) => {
    const a = companyName(r).toLowerCase().replace(/[^a-z]/g, "");
    const b = r.int(2) ? a.slice(0, a.length - r.int(3)) + r.pick(["", "s", "x"]) : companyName(r).toLowerCase().replace(/[^a-z]/g, "");
    return [S(a), S(b)];
  }],
  ["py_title", (r) => [S(randomText(r, 24))]],
  ["py_lower", (r) => [S(randomText(r, 24))]],
  ["py_sub_nonword", (r) => [S(randomText(r, 24))]],
  ["py_splitlines", (r) => [S(randomText(r, 24))]],
];

function fuzzCases(perFn: number, seed: number): Case[] {
  const r = rng(seed);
  const out: Case[] = [];
  for (const [fn, gen] of FUZZ_FNS) for (let i = 0; i < perFn; i++) out.push(c(fn, ...gen(r)));
  return out;
}

/** Exhaustive sweeps over every code point Python 3.9 knows (Unicode 13), in chunks. */
function unicodeCases(assigned: [number, number][]): Case[] {
  const cps: number[] = [];
  for (const [a, b] of assigned) for (let cp = a; cp <= b; cp++) cps.push(cp);
  const out: Case[] = [];
  const chunk = 1024;
  for (let i = 0; i < cps.length; i += chunk) {
    const part = cps.slice(i, i + chunk).map((cp) => String.fromCodePoint(cp));
    out.push(c("py_title", S(part.map((ch) => ` ${ch}x`).join(""))));
    out.push(c("py_title", S(part.map((ch) => ` A${ch}x`).join(""))));
    out.push(c("py_lower", S(part.join(" "))));
    out.push(c("strip_accents", S(part.join(" "))));
    out.push(c("py_sub_nonword", S(part.join(""))));
    out.push(c("norm_header", S(part.join(""))));
    out.push(c("name_tokens", S(part.join(" "))));
  }
  const digits = cps.map((cp) => String.fromCodePoint(cp)).filter((ch) => /\p{Nd}/u.test(ch));
  out.push(c("py_int_digits", S(digits.join(" "))), c("py_int_digits", S(digits.join(""))));
  const spaceLike = cps.map((cp) => String.fromCodePoint(cp)).filter((ch) => /[\p{Z}\p{Cc}\p{Cf}]/u.test(ch));
  for (const ch of spaceLike) out.push(c("s", S(`${ch}a${ch}`)), c("py_splitlines", S(`a${ch}b`)));
  return out;
}

/** Reader inputs: committed synthetic inbox files plus generated edge files in `tmp`. */
async function readerCases(tmp: string): Promise<Case[]> {
  const files = [
    path.join(SYNTHETIC, "Mau_research.csv"),
    path.join(SYNTHETIC, "Mau_research_aliases.csv"),
    path.join(SYNTHETIC, "inbox/research_semicolon_multilang.csv"),
    path.join(SYNTHETIC, "inbox/research_bom.csv"),
    path.join(SYNTHETIC, "inbox/contacts_utf16.tsv"),
    path.join(SYNTHETIC, "inbox/accounts_name_location.csv"),
    path.join(SYNTHETIC, "xlsx/cell_types.xlsx"),
    path.join(SYNTHETIC, "xlsx/dimension_correct.xlsx"),
  ];
  const generated: [string, Uint8Array][] = [
    // Not UTF-8, odd length → cp1258 (Vietnamese precomposed letters + combining tone bytes).
    ["cp1258_odd.csv", Uint8Array.from([...Buffer.from("Company;Country;Notes\nC"), 0xf4, ...Buffer.from("ng ty "), 0xd0, 0xe0, ...Buffer.from(" N"), 0xb5, ...Buffer.from("ng;Vietnam;xy\n")])],
    // An undefined cp1258 byte (0x81), odd length → latin-1.
    ["latin1_odd.csv", Uint8Array.from([...Buffer.from("Company,Country\nAcme"), 0x81, 0xe9, ...Buffer.from(",France!\n")])],
    // Even length, not UTF-8, no BOM → Python decodes as UTF-16-LE garbage; no header is found.
    ["utf16_guess.csv", Uint8Array.from([...Buffer.from("Company,Country\nAcm"), 0xe9, ...Buffer.from(",FR\n")])],
    ["utf16be_bom.txt", Uint8Array.from([0xfe, 0xff, ...[..."Company\tWebsite\nAcme\tacme.com\n"].flatMap((ch) => [0, ch.charCodeAt(0)])])],
    ["utf16le_nobom.csv", Uint8Array.from([..."Company,Country\nA,B\n"].flatMap((ch) => [ch.charCodeAt(0), 0]))],
    ["nul_line.csv", Buffer.from("Company,Country\nAc\0me,VN\n")],
    ["quotes.csv", Buffer.from('Company,Notes,Website\n"multi\nline",x"y"z,"a""b"\n"open quote,never closed\nnext,line\n')],
    ["tabs_majority.csv", Buffer.from("Company\tCountry\tNotes\nA, Inc\tVN\tx,y\n")],
    ["semicolon_wins.csv", Buffer.from("Company;Country;Website\nA;VN;a.vn\nB;TH;b.co.th\n")],
    // Delimiter rule: ";" needs MORE than twice the count of the other delimiter.
    ["semicolon_exactly_double.csv", Buffer.from("Company;Country;Notes,x\n")],
    ["semicolon_over_double.csv", Buffer.from("Company;Country;Notes;City,x\nA;VN;n;Hue\n")],
    ["semicolon_under_double.csv", Buffer.from("Company,Country;x,Notes;y;z\nA,VN;1,n\n")],
    ["tabs_equal_commas.csv", Buffer.from("Company,Country\tx\nA,VN\ty\n")],
    ["tsv_with_commas.tsv", Buffer.from("Company\tNotes, long, text\nA\tx, y, z\n")],
    ["text_suffix.txt", Buffer.from("Company,Country\nA,VN\n")],
    ["upper_suffix.CSV", Buffer.from("Company,Country\nA,VN\n")],
    ["utf16be_wide.csv", Uint8Array.from([0xfe, 0xff, ...[..."Company,Country\nCông ty Ế,VN\n"].flatMap((ch) => [ch.charCodeAt(0) >> 8, ch.charCodeAt(0) & 255])])],
    ["person_no_contact.csv", Buffer.from("Full name,Title\nAn Test,CTO\n")],
    ["person_email.csv", Buffer.from("Full name,Email\nAn Test,an@x-test.vn\n")],
    ["blank_rows.csv", Buffer.from("Company,Country\n,\n -,n/a\nA,\n\n")],
    ["two_headers.csv", Buffer.from("Company,Country\nA,VN\nCompany,Website\nB,b.vn\n")],
    ["late_header.csv", Buffer.from(`${"title line\n".repeat(14)}Company,Country\nA,VN\n`)],
    ["too_late_header.csv", Buffer.from(`${"title line\n".repeat(15)}Company,Country\nA,VN\n`)],
    ["empty.csv", new Uint8Array()],
    ["person_only.csv", Buffer.from("Full name,LinkedIn\nAn Test,https://www.linkedin.com/in/an-test\n")],
    ["mixed_breaks.csv", Buffer.from("Company,Country\r\nA,VN\rB,TH\u000bC\u000cD,SG\r\n\r\n")],
    ["long_field.csv", Buffer.from(`Company,Notes\nA,${"x".repeat(131_073)}\n`)],
    ["limit_field.csv", Buffer.from(`Company,Notes\nA,${"x".repeat(131_072)}\n`)],
    ["not_a_workbook.xlsx", Buffer.from("this is not a zip")],
  ];
  for (const [name, bytes] of generated) {
    writeFileSync(path.join(tmp, name), bytes);
    files.push(path.join(tmp, name));
  }
  files.push(await writeWorkbook(path.join(tmp, "inbox.xlsx")));
  const wrongDimension = ["a1", "a1_c2", "oversized", "missing"].map((n) => path.join(SYNTHETIC, `xlsx/dimension_${n}.xlsx`));
  return [...files.map((f) => c("read_table_rows", T.path(f))), ...wrongDimension.map((f): Case => ({ ...c("read_table_rows", T.path(f)), dev: "D17" }))];
}

/** A synthetic research workbook with the cell types openpyxl distinguishes. */
async function writeWorkbook(file: string): Promise<string> {
  const wb = new ExcelJS.Workbook();
  wb.addWorksheet("README").addRows([["How to use"], ["Company", "Website"], ["Readme Co", "readme.com"]]);
  const data = wb.addWorksheet("Research Q1");
  data.addRow(["Research list (synthetic)"]);
  data.addRow([]);
  data.addRow(["Company Name", "Website", "HQ Country", "Employees", "Last touch", "Fit score", "Notes", "Active", ""]);
  data.addRow(["Siam Lotus Co., Ltd.", "siamlotus-test.co.th", "Thailand", 250, new Date(Date.UTC(2024, 0, 15)), 4.5, { richText: [{ text: "Rich " }, { text: "notes", font: { bold: true } }] }, true]);
  data.addRow(["Sao Mai Test JSC", { text: "saomai-test.vn", hyperlink: "https://saomai-test.vn" }, "Việt Nam", 1000, new Date(Date.UTC(2024, 1, 29, 13, 45, 30)), { formula: "2+3", result: 5 }, { error: "#N/A" }, false]);
  data.addRow([]);
  data.addRow(["Merged Co", "merged-test.com", "Japan", { formula: "A1", result: undefined }, new Date(Date.UTC(1899, 11, 30, 10, 30, 0)), 3, "time-only cell", null]);
  data.mergeCells("G7:H7");
  data.addRow(["北京星河科技有限公司", "xinghe-test.cn", "China", 12.75, "2024-03-01", 1e16, "Long \u2028 text", null]);
  wb.addWorksheet("Lists").addRows([["Company"], ["List Co"]]);
  const contacts = wb.addWorksheet("Contacts");
  contacts.addRow(["Full name", "Email", "Title"]);
  contacts.addRow(["An Test", "an.test@gmail.com", "CTO"]);
  contacts.getCell("E5").value = "stray cell";
  wb.addWorksheet("Empty");
  const pivot = wb.addWorksheet("Pivot 2024");
  pivot.addRow(["Company"]);
  await wb.xlsx.writeFile(file);
  return file;
}

export async function buildCases(opts: { tmp: string; assigned: [number, number][]; fuzzPerFn?: number; seed?: number }): Promise<Case[]> {
  return [...handCases(), ...fuzzCases(opts.fuzzPerFn ?? 150, opts.seed ?? 20261220), ...unicodeCases(opts.assigned), ...(await readerCases(opts.tmp))];
}
