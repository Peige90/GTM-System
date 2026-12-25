// Display formatting shared by server and client components. Dates arrive as
// ISO `YYYY-MM-DD` strings (calendar days) or Date instants.

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const LONG_MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** `2026-12-12` → `12 Dec 2026` (or `12 Dec` with `short`). */
export function formatDay(iso: string | null | undefined, opts: { short?: boolean } = {}): string {
  if (!iso) return "—";
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  if (!m) return iso;
  const s = `${Number(m[3])} ${MONTHS[Number(m[2]) - 1]}`;
  return opts.short ? s : `${s} ${m[1]}`;
}

/** An instant as a calendar day in `tz`. */
export function formatInstant(at: Date | string, tz: string, opts: { short?: boolean; time?: boolean } = {}): string {
  const d = typeof at === "string" ? new Date(at) : at;
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(d);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  const day = formatDay(`${get("year")}-${get("month")}-${get("day")}`, opts);
  return opts.time ? `${day} · ${get("hour")}:${get("minute")}` : day;
}

export function monthName(month: string): string {
  const m = /^(\d{4})-(\d{2})$/.exec(month);
  return m ? LONG_MONTHS[Number(m[2]) - 1]! : month;
}

export function shortMonth(month: string): string {
  const m = /^(\d{4})-(\d{2})$/.exec(month);
  return m ? `${MONTHS[Number(m[2]) - 1]} ${m[1]}` : month;
}

const int = new Intl.NumberFormat("en-US");
export function formatInt(n: number | null | undefined): string {
  return n === null || n === undefined ? "—" : int.format(n);
}

export function formatPercent(r: number | null | undefined): string {
  return r === null || r === undefined ? "—" : `${Math.round(r * 100)}%`;
}

/** `350000` → `$350k`, `1000000` → `$1.0M`. */
export function formatUsdShort(n: number | null | undefined): string {
  if (n === null || n === undefined) return "—";
  if (Math.abs(n) >= 1_000_000) return `$${(n / 1_000_000).toFixed(1)}M`;
  if (Math.abs(n) >= 1_000) return `$${Math.round(n / 1_000)}k`;
  return `$${int.format(n)}`;
}

export function formatUsd(v: string | number | null | undefined): string {
  if (v === null || v === undefined || v === "") return "—";
  const n = Number(v);
  return Number.isFinite(n) ? `US$${int.format(n)}` : String(v);
}

export function initials(name: string | null | undefined): string {
  const words = (name ?? "").trim().split(/\s+/u).filter(Boolean);
  if (words.length === 0) return "?";
  const first = Array.from(words[0]!)[0] ?? "";
  const last = words.length > 1 ? (Array.from(words[words.length - 1]!)[0] ?? "") : (Array.from(words[0]!)[1] ?? "");
  return `${first}${last}`.toUpperCase();
}
