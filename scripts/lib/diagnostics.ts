// Diagnostic printer for every command that reads real customer data
// (build plan Principle 2, B-4; G2 parity:real, G3 migrate-excel --dry-run, G7a).
// Output may contain only counts, enumerated labels, row numbers, HMACs and
// character-class signatures — never keys, cell values or file names. The
// printer enforces this by construction: it accepts only SafeValue objects made
// by the constructors below and throws on anything else, including plain strings.
// Errors are reported by class and code only.
// tests/unit/pii-canary.test.ts runs a fake pipeline over marker data through this
// module and fails if a marker reaches stdout, stderr or an evidence file.
import { createHmac } from "node:crypto";
import { writeEvidence } from "./evidence";

const BRAND = Symbol("safe-value");
export type SafeValue = { readonly [BRAND]: true; readonly text: string };

const safe = (text: string): SafeValue => Object.freeze({ [BRAND]: true as const, text });
export const isSafe = (v: unknown): v is SafeValue => typeof v === "object" && v !== null && (v as Record<symbol, unknown>)[BRAND] === true;

/** A count or measure. */
export function count(n: number): SafeValue {
  if (!Number.isFinite(n)) throw new Error("count must be finite");
  return safe(String(n));
}

/** A label from code (function name, field id, diff class): lowercase identifier, never data. */
export function label(id: string): SafeValue {
  if (!/^[a-z][a-z0-9_.:-]{0,63}$/.test(id)) throw new Error("label must be a code identifier");
  return safe(id);
}

/** 1-based row number in the source sheet (`--show-row <n>` lets the user look at it themselves). */
export function row(n: number): SafeValue {
  if (!Number.isInteger(n) || n < 1) throw new Error("row must be a positive integer");
  return safe(`row:${n}`);
}

/** Keyed hash of a value (16 hex chars), to correlate the same value across runs without showing it. */
export function hmac(value: string, key: string): SafeValue {
  if (key.length < 32) throw new Error("hmac key must be at least 32 characters");
  return safe(`h:${createHmac("sha256", key).update(value, "utf8").digest("hex").slice(0, 16)}`);
}

/** Unicode general categories, run-length encoded: "Công ty" -> "Lu1 Ll1 Mn1 Ll2 Zs1 Ll2" (after NFD). */
export function charClasses(value: string, form: "NFC" | "NFD" = "NFD"): SafeValue {
  const cats = ["Lu", "Ll", "Lt", "Lm", "Lo", "Mn", "Mc", "Me", "Nd", "Nl", "No", "Pc", "Pd", "Ps", "Pe", "Pi", "Pf", "Po", "Sm", "Sc", "Sk", "So", "Zs", "Zl", "Zp", "Cc", "Cf", "Co", "Cn"];
  const res = cats.map((c) => [c, new RegExp(`^\\p{${c}}$`, "u")] as const);
  const runs: [string, number][] = [];
  for (const ch of value.normalize(form)) {
    const cat = res.find(([, re]) => re.test(ch))?.[0] ?? "Cn";
    const last = runs[runs.length - 1];
    if (last && last[0] === cat) last[1]++;
    else runs.push([cat, 1]);
  }
  return safe(runs.map(([c, n]) => `${c}${n}`).join(" ") || "empty");
}

/** Index of the first differing code point of two values, or -1. */
export function firstDiff(a: string, b: string): SafeValue {
  const x = [...a];
  const y = [...b];
  const n = Math.max(x.length, y.length);
  for (let i = 0; i < n; i++) if (x[i] !== y[i]) return safe(String(i));
  return safe("-1");
}

export type DiagnosticRecord = Record<string, SafeValue>;

export type DiagnosticsOptions = {
  /** Where lines go; default stdout. */
  out?: (line: string) => void;
  /** Evidence name for writeEvidence (~/GTM-evidence or GTM_EVIDENCE_DIR); none = no file. */
  evidenceName?: string;
};

export function createDiagnostics(opts: DiagnosticsOptions = {}) {
  const out = opts.out ?? ((l: string) => process.stdout.write(`${l}\n`));
  const lines: string[] = [];
  const emit = (line: string) => {
    lines.push(line);
    out(line);
  };
  const render = (record: DiagnosticRecord) => {
    const parts: string[] = [];
    for (const [k, v] of Object.entries(record)) {
      if (!/^[a-zA-Z][a-zA-Z0-9_]{0,40}$/.test(k)) throw new Error("diagnostic key must be an identifier");
      if (!isSafe(v)) throw new Error(`diagnostic value for ${k} is not a SafeValue`);
      parts.push(`${k}=${v.text}`);
    }
    return parts.join(" ");
  };
  return {
    /** One line: `<event> key=value …`. */
    line(event: string, record: DiagnosticRecord = {}) {
      emit(`${label(event).text}${Object.keys(record).length ? ` ${render(record)}` : ""}`);
    },
    /** Error class and code only. */
    error(event: string, err: unknown) {
      const e = (err ?? {}) as { name?: unknown; code?: unknown };
      const name = typeof e.name === "string" && /^[A-Za-z]{1,40}$/.test(e.name) ? e.name : "Error";
      const code = typeof e.code === "string" && /^[A-Za-z0-9_]{1,64}$/.test(e.code) ? e.code : "none";
      emit(`${label(event).text} error=${name} code=${code}`);
    },
    /** Writes every line emitted so far to the evidence file (mode 600); returns its path. */
    saveEvidence(): string | null {
      return opts.evidenceName ? writeEvidence(opts.evidenceName, lines) : null;
    },
  };
}
