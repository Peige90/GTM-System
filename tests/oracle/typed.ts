// Typed values exchanged with tests/oracle/run_engine.py (P-1). Python keeps
// int/float/date/tuple apart; JS has one number type, so the comparison treats
// PY int and float and the port's number as one class ("num").
export type Typed =
  | { t: "none" }
  | { t: "str"; v: string }
  | { t: "int"; v: number }
  | { t: "float"; v: number | "nan" | "inf" | "-inf" }
  | { t: "num"; v: number }
  | { t: "bool"; v: boolean }
  | { t: "date" | "datetime" | "time"; v: string }
  | { t: "list" | "tuple" | "set"; v: Typed[] }
  | { t: "dict"; v: [Typed, Typed][] }
  | { t: "path"; v: string }
  | { t: "error"; v: string };

export type Case = { fn: string; args: Typed[]; dev?: "D6" };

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
    case "time":
      return new Date(`${e.v.slice(0, 23)}Z`);
    case "list":
    case "tuple":
    case "set":
      return e.v.map(decode);
    case "dict":
      return Object.fromEntries(e.v.map(([k, x]) => [String(decode(k)), decode(x)]));
    case "path":
      return { path: e.v } satisfies PathArg;
    case "error":
      throw new Error("an error is not an argument");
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

const numOf = (e: Typed): number | null => {
  if (e.t === "num" || e.t === "int") return e.v;
  if (e.t === "float") return e.v === "nan" ? NaN : e.v === "inf" ? Infinity : e.v === "-inf" ? -Infinity : e.v;
  return null;
};

export type CompareOptions = {
  /** D12: drop the port's `last_touch` mapping entries that PY does not have. */
  d12?: boolean;
  /** Counter for dropped D12 entries. */
  onD12?: () => void;
};

const canonical = (e: Typed): string => JSON.stringify(e);

/** Deep typed equality (PY value first, port value second). */
export function equal(py: Typed, ts: Typed, opts: CompareOptions = {}): boolean {
  const pn = numOf(py);
  const tn = numOf(ts);
  if (pn !== null || tn !== null) return pn !== null && tn !== null && (Object.is(pn, tn) || (pn === tn && pn === 0) || (Number.isNaN(pn) && Number.isNaN(tn)));
  if (py.t === "time" && ts.t === "str") return py.v === ts.v; // the port yields str(time) for time-only cells
  if (py.t !== ts.t) return false;
  switch (py.t) {
    case "none":
      return true;
    case "str":
    case "bool":
    case "date":
    case "datetime":
    case "time":
    case "path":
      return py.v === (ts as typeof py).v;
    case "error":
      return true; // both sides raised; exception classes differ by language
    case "list":
    case "tuple": {
      const b = (ts as typeof py).v;
      return py.v.length === b.length && py.v.every((x, i) => equal(x, b[i]!, opts));
    }
    case "set": {
      const a = py.v.map(canonical).sort();
      const b = (ts as typeof py).v.map(canonical).sort();
      return a.length === b.length && a.every((x, i) => x === b[i]);
    }
    case "dict": {
      let b = (ts as typeof py).v;
      if (opts.d12) {
        const pyKeys = new Set(py.v.map(([k]) => canonical(k)));
        b = b.filter(([k, x]) => {
          const drop = x.t === "str" && x.v === "last_touch" && !pyKeys.has(canonical(k));
          if (drop) opts.onD12?.();
          return !drop;
        });
      }
      return py.v.length === b.length && py.v.every(([k, x], i) => equal(k, b[i]![0], opts) && equal(x, b[i]![1], opts));
    }
    default:
      return false;
  }
}
