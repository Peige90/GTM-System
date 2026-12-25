// Typed values exchanged with tests/oracle/run_engine.py (P-1), and the mapping
// from and to the port's JS values. The comparison is in compare.ts.
export type Typed =
  | { t: "none" }
  | { t: "str"; v: string }
  | { t: "int"; v: number }
  | { t: "float"; v: number | "nan" | "inf" | "-inf" }
  | { t: "num"; v: number }
  | { t: "bool"; v: boolean }
  | { t: "date" | "datetime" | "time" | "timedelta"; v: string }
  | { t: "list" | "tuple" | "set"; v: Typed[] }
  | { t: "dict"; v: [Typed, Typed][] }
  | { t: "path"; v: string }
  | { t: "error"; v: string };

/** `dev`: the registered deviation (PLAN §3.4) this case is allowed to show; compare.ts still proves it. */
export type Case = { fn: string; args: Typed[]; dev?: "D6" | "D17" };

export const T = {
  none: { t: "none" } as Typed,
  str: (v: string): Typed => ({ t: "str", v }),
  int: (v: number): Typed => ({ t: "int", v }),
  float: (v: number): Typed => ({ t: "float", v: Number.isNaN(v) ? "nan" : v === Infinity ? "inf" : v === -Infinity ? "-inf" : v }),
  bool: (v: boolean): Typed => ({ t: "bool", v }),
  date: (v: string): Typed => ({ t: "date", v }),
  datetime: (v: string): Typed => ({ t: "datetime", v }),
  list: (v: Typed[]): Typed => ({ t: "list", v }),
  dict: (v: Record<string, Typed>): Typed => ({ t: "dict", v: Object.entries(v).map(([k, x]) => [T.str(k), x]) }),
  path: (v: string): Typed => ({ t: "path", v }),
};

/** A path argument, read by the adapter (read_table_rows). */
export type PathArg = { path: string };

/** Typed → JS value for the TypeScript port. */
export function decode(e: Typed): unknown {
  switch (e.t) {
    case "none":
      return null;
    case "str":
    case "bool":
    case "int":
    case "num":
      return e.v;
    case "float":
      return e.v === "nan" ? NaN : e.v === "inf" ? Infinity : e.v === "-inf" ? -Infinity : e.v;
    case "date":
      return new Date(`${e.v}T00:00:00Z`);
    case "datetime":
      return new Date(`${e.v.slice(0, 23)}Z`);
    case "list":
    case "tuple":
    case "set":
      return e.v.map(decode);
    case "dict":
      return Object.fromEntries(e.v.map(([k, x]) => [String(decode(k)), decode(x)]));
    case "path":
      return { path: e.v } satisfies PathArg;
    default:
      throw new Error(`${e.t} is not an argument`);
  }
}

const pad = (n: number, w: number) => String(n).padStart(w, "0");

/** Python datetime.isoformat() of a naive datetime held as a UTC Date. */
export function isoDateTime(d: Date): string {
  const base = d.toISOString().slice(0, 19);
  const ms = d.getUTCMilliseconds();
  return ms ? `${base}.${pad(ms * 1000, 6)}` : base;
}

/** JS value from the port → Typed. */
export function encode(v: unknown): Typed {
  if (v === null || v === undefined) return T.none;
  if (typeof v === "string") return T.str(v);
  if (typeof v === "number") return { t: "num", v };
  if (typeof v === "boolean") return T.bool(v);
  if (v instanceof Date) return { t: "datetime", v: isoDateTime(v) };
  if (Array.isArray(v)) return T.list(v.map(encode));
  if (v instanceof Map) return { t: "dict", v: [...v].map(([k, x]) => [encode(k), encode(x)]) };
  if (v instanceof Set) return { t: "set", v: [...v].map(encode) };
  throw new Error(`cannot encode ${typeof v}`);
}
