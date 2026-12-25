// Status vocabulary and free-mail list ported from gtm_merge.py (PY): STATUS_RANK
// (21, kept in ./vocab), FREE_MAIL (22), map_status (323). Pure module: no I/O.
import { type Cell, pyRegex, s } from "./normalize";
import type { Status } from "./vocab";

export { STATUS_RANK, STATUSES, type Status } from "./vocab";

/** PY FREE_MAIL (22): email domains that never identify a company. */
export const FREE_MAIL: ReadonlySet<string> = new Set([
  "gmail.com", "yahoo.com", "hotmail.com", "outlook.com", "bigpond.com", "icloud.com", "live.com", "me.com", "web3.com", "yahoo.com.sg",
  "hotmail.co.th", "googlemail.com", "protonmail.com", "proton.me", "aol.com", "msn.com", "qq.com", "163.com", "yahoo.co.uk", "hotmail.co.uk",
]);

const QUALIFIED = pyRegex(String.raw`qualif|opportun|deal|proposal|negotiat|won|closed|sql`);
const MEETING = pyRegex(String.raw`meet|call|demo|met\b|discovery|catch ?up`);
const OUTREACH = pyRegex(String.raw`outreach|contact|sent|connect|repl|email|messag|inmail|touch|follow`);

/** PY map_status (323): free-text status → one of the four statuses by keyword; "" when empty. */
export function mapStatus(v: Cell): Status | "" {
  const t = s(v).toLowerCase();
  if (!t) return "";
  if (QUALIFIED.test(t)) return "Qualified Lead";
  if (MEETING.test(t)) return "Meeting";
  if (OUTREACH.test(t)) return "Outreach";
  return "Target";
}
