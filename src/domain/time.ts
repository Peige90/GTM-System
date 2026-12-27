// Calendar days in APP_TIMEZONE (PLAN M4: "today tính theo APP_TIMEZONE, mặc
// định Asia/Ho_Chi_Minh"; computed once per request). Dates are ISO strings
// `YYYY-MM-DD`; instants are Date. A Clock is injected wherever "now" matters
// so the engine, parity runs and tests can pin it (PY uses today and file
// mtimes in labels and notes, PY 394, 883-891). Pure module: no I/O.

export const DEFAULT_TIMEZONE = "Asia/Ho_Chi_Minh";

export interface Clock {
  now(): Date;
}

export const systemClock: Clock = { now: () => new Date() };

/** A clock frozen at `at` (tests, parity, seeds). */
export function fixedClock(at: Date | string): Clock {
  const t = new Date(at);
  if (Number.isNaN(t.getTime())) throw new Error("fixedClock: invalid date");
  return { now: () => new Date(t) };
}

export type IsoDate = string;
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

export function isIsoDate(v: string): boolean {
  const m = ISO_DATE.exec(v);
  if (!m) return false;
  const d = new Date(Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!));
  return d.toISOString().slice(0, 10) === v;
}

function parts(v: IsoDate): [number, number, number] {
  if (!isIsoDate(v)) throw new Error(`not an ISO date: ${v.length > 20 ? "(long value)" : v}`);
  const m = ISO_DATE.exec(v)!;
  return [+m[1]!, +m[2]!, +m[3]!];
}

/** Validates an IANA zone name; falls back to DEFAULT_TIMEZONE when empty. Throws on an unknown zone. */
export function resolveTimezone(value: string | undefined | null): string {
  const tz = value?.trim() || DEFAULT_TIMEZONE;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
  } catch {
    throw new Error("APP_TIMEZONE is not a valid IANA time zone.");
  }
  return tz;
}

const formatters = new Map<string, Intl.DateTimeFormat>();
function formatter(tz: string): Intl.DateTimeFormat {
  let f = formatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-CA", {
      timeZone: tz,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    });
    formatters.set(tz, f);
  }
  return f;
}

function zonedFields(at: Date, tz: string) {
  const o: Record<string, number> = {};
  for (const p of formatter(tz).formatToParts(at)) if (p.type !== "literal") o[p.type] = Number(p.value);
  return { y: o.year!, m: o.month!, d: o.day!, h: o.hour!, mi: o.minute!, s: o.second! };
}

/** Offset of `tz` from UTC at instant `at`, in milliseconds. */
function offsetMs(at: Date, tz: string): number {
  const z = zonedFields(at, tz);
  const asUtc = Date.UTC(z.y, z.m - 1, z.d, z.h, z.mi, z.s);
  return asUtc - Math.floor(at.getTime() / 1000) * 1000;
}

/** Calendar date of instant `at` in `tz`. */
export function dateInZone(at: Date, tz: string = DEFAULT_TIMEZONE): IsoDate {
  const z = zonedFields(at, tz);
  return `${String(z.y).padStart(4, "0")}-${String(z.m).padStart(2, "0")}-${String(z.d).padStart(2, "0")}`;
}

/** Today in `tz` (compute once per request and pass it down). */
export function today(clock: Clock = systemClock, tz: string = DEFAULT_TIMEZONE): IsoDate {
  return dateInZone(clock.now(), tz);
}

/** The UTC instant of 00:00 on `date` in `tz` (handles DST: the first instant whose local date is `date`). */
export function startOfDay(date: IsoDate, tz: string = DEFAULT_TIMEZONE): Date {
  const [y, m, d] = parts(date);
  const naive = Date.UTC(y, m - 1, d);
  let guess = naive - offsetMs(new Date(naive), tz);
  // Re-evaluate once with the offset at the guess (DST transitions).
  guess = naive - offsetMs(new Date(guess), tz);
  // Days that start inside a DST gap: move forward to the first instant of that date.
  while (dateInZone(new Date(guess), tz) < date) guess += 15 * 60 * 1000;
  return new Date(guess);
}

/** The UTC instant of the wall-clock time `date hh:mm` in `tz` (merge-log "Ngày chạy", gate G5 C4). */
export function wallTimeInZone(date: IsoDate, hour: number, minute: number, tz: string = DEFAULT_TIMEZONE): Date {
  const [y, m, d] = parts(date);
  const naive = Date.UTC(y, m - 1, d, hour, minute);
  let guess = naive - offsetMs(new Date(naive), tz);
  guess = naive - offsetMs(new Date(guess), tz);
  return new Date(guess);
}

/** [start, end) instants of `date` in `tz`. */
export function dayBounds(date: IsoDate, tz: string = DEFAULT_TIMEZONE): { start: Date; end: Date } {
  return { start: startOfDay(date, tz), end: startOfDay(addDays(date, 1), tz) };
}

export function addDays(date: IsoDate, n: number): IsoDate {
  const [y, m, d] = parts(date);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

/** Whole days from `from` to `to` (to − from); both are calendar dates. */
export function daysBetween(from: IsoDate, to: IsoDate): number {
  const [y1, m1, d1] = parts(from);
  const [y2, m2, d2] = parts(to);
  return Math.round((Date.UTC(y2, m2 - 1, d2) - Date.UTC(y1, m1 - 1, d1)) / 86_400_000);
}

/**
 * Start of the "last N days" window (PLAN M4 researchWithinDays):
 * `>= start of day (today − (N − 1))` in `tz`. N = 30 covers today and the 29 days before.
 */
export function windowStart(todayDate: IsoDate, days: number, tz: string = DEFAULT_TIMEZONE): Date {
  if (!Number.isInteger(days) || days < 1) throw new Error("days must be a positive integer");
  return startOfDay(addDays(todayDate, -(days - 1)), tz);
}

/** `YYYY-MM` of a date. */
export function monthOf(date: IsoDate): string {
  parts(date);
  return date.slice(0, 7);
}

/** [start, end) instants of month `YYYY-MM` in `tz` (goals, PLAN M4 goalProgress). */
export function monthBounds(month: string, tz: string = DEFAULT_TIMEZONE): { start: Date; end: Date } {
  const m = /^(\d{4})-(\d{2})$/.exec(month);
  if (!m || +m[2]! < 1 || +m[2]! > 12) throw new Error("month must be YYYY-MM");
  const first = `${m[1]}-${m[2]}-01`;
  const next = new Date(Date.UTC(+m[1]!, +m[2]!, 1)).toISOString().slice(0, 10);
  return { start: startOfDay(first, tz), end: startOfDay(next, tz) };
}
