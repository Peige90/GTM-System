// Structured logger with PII redaction (PLAN §3.1 log.ts, §6-2, P-5, B-4).
//
// Two rules:
// 1. Events are identifiers and fields are numbers, booleans, null, or strings
//    that pass redactText() (emails, phone-like digit runs and long tokens are
//    masked). Use it for app logs (counts, ids, error codes).
// 2. Code that touches real customer data (parity:real, migrate-excel, import
//    preview diagnostics) must not log free text at all: it uses
//    scripts/lib/diagnostics.ts, which only prints values built from counts,
//    row numbers, HMACs and character-class signatures. Pattern redaction cannot
//    recognise a company or person name; only construction can keep them out.
// No dependency on Next.js or the database: scripts import this too.

const EMAIL = /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}.-]+\.[\p{L}]{2,}/gu;
/** Phone-like: 7+ digits with optional separators and a leading +. */
const PHONE = /\+?\d[\d\s().-]{5,}\d/g;
/** Long opaque tokens (secrets, session tokens, hashes of something sensitive). */
const TOKEN = /\b[A-Za-z0-9_-]{32,}\b/g;

export function redactText(s: string): string {
  return s.replace(EMAIL, "[email]").replace(PHONE, "[phone]").replace(TOKEN, "[token]");
}

export type LogValue = string | number | boolean | null;
export type LogFields = Record<string, LogValue>;
export type LogSink = (line: string) => void;

const EVENT = /^[a-z][a-z0-9_.:-]{0,63}$/;
const FIELD = /^[a-zA-Z][a-zA-Z0-9_]{0,63}$/;
/** Keys whose values are dropped whatever they hold. */
const FORBIDDEN_KEYS = /pass(word)?|secret|token|cookie|authorization|email|phone/i;

function clean(fields: LogFields): Record<string, LogValue> {
  const out: Record<string, LogValue> = {};
  for (const [k, v] of Object.entries(fields)) {
    if (!FIELD.test(k)) continue;
    if (FORBIDDEN_KEYS.test(k)) {
      out[k] = "[redacted]";
      continue;
    }
    if (typeof v === "string") out[k] = redactText(v).slice(0, 500);
    else if (typeof v === "number" || typeof v === "boolean" || v === null) out[k] = v;
  }
  return out;
}

/** Error class and code only; never the message (it may quote data). */
export function errorFields(err: unknown): LogFields {
  if (err && typeof err === "object") {
    const e = err as { name?: unknown; code?: unknown };
    return {
      errorName: typeof e.name === "string" && /^[A-Za-z]{1,40}$/.test(e.name) ? e.name : "Error",
      errorCode: typeof e.code === "string" && /^[A-Za-z0-9_]{1,64}$/.test(e.code) ? e.code : null,
    };
  }
  return { errorName: "Unknown", errorCode: null };
}

export function createLogger(sink: { info: LogSink; error: LogSink } = { info: (l) => console.info(l), error: (l) => console.error(l) }) {
  const line = (event: string, fields: LogFields) => {
    if (!EVENT.test(event)) throw new Error("log event must be an identifier");
    return JSON.stringify({ event, ...clean(fields) });
  };
  return {
    /**
     * A failed query (src/server/db/safe-db.ts). The values are SQL identifiers
     * and SQLSTATEs already checked by shape, so the long-token mask is skipped
     * (constraint names are often longer than 32 characters).
     */
    dbError: (fields: Record<"code" | "constraint" | "table" | "routine", string | null>) => sink.error(JSON.stringify({ event: "db_error", ...fields })),
    info: (event: string, fields: LogFields = {}) => sink.info(line(event, fields)),
    error: (event: string, err: unknown, fields: LogFields = {}) => sink.error(line(event, { ...fields, ...errorFields(err) })),
  };
}

export const log = createLogger();
