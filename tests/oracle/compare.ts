// Comparison of a PY result with the port's result (P-1). A difference is only
// accepted when the case shows a deviation registered in PLAN §3.4, and each
// deviation is proved by rule, not waved through:
//   D6  a float with an integral value prints "250.0" in PY and "250" in the
//       port. Derived functions: the port run on the text "250.0" must give
//       PY's result, and on the text "250" its own. Reader cells: the value is
//       equal, the int/float type is not; such cells are counted (`floatCells`).
//   D12 the port maps Last touch headers; PY has no entry for that column.
//   D17 a wrong <dimension> tag: the port reads the same as with a correct tag,
//       and PY's result is the part inside the tag (or the same plus padding).
import path from "node:path";
import { PORT } from "./port";
import { type Case, type Typed, T, decode } from "./typed";

const numOf = (e: Typed): number | null => {
  if (e.t === "num" || e.t === "int") return e.v;
  if (e.t === "float") return e.v === "nan" ? NaN : e.v === "inf" ? Infinity : e.v === "-inf" ? -Infinity : e.v;
  return null;
};

/** A PY float whose text differs from the port's (D6). */
const isIntegralFloat = (e: Typed): e is { t: "float"; v: number } => e.t === "float" && typeof e.v === "number" && Number.isInteger(e.v) && Math.abs(e.v) < 1e16;

export type Notes = { floatCells: number; d12: number };
type Options = { cells?: boolean; d12?: boolean };

const canonical = (e: Typed): string => JSON.stringify(e);

/** Deep typed equality (PY value first, port value second). */
export function equal(py: Typed, ts: Typed, opts: Options = {}, notes: Notes = { floatCells: 0, d12: 0 }): boolean {
  const pn = numOf(py);
  const tn = numOf(ts);
  if (pn !== null || tn !== null) {
    if (pn === null || tn === null) return false;
    // JS has one number type. num() and ratio() always return numbers used in arithmetic; for reader
    // cells the type matters, because s() prints it: count those.
    if (opts.cells && isIntegralFloat(py)) notes.floatCells++;
    return pn === tn || (Number.isNaN(pn) && Number.isNaN(tn));
  }
  // The port yields str(time) / str(timedelta) for time-only and elapsed-time cells: what s() reads in PY.
  if ((py.t === "time" || py.t === "timedelta") && ts.t === "str") return py.v === ts.v;
  if (py.t !== ts.t) return false;
  switch (py.t) {
    case "none":
    case "error": // both sides raised; exception classes differ by language
      return true;
    case "list":
    case "tuple": {
      const b = (ts as typeof py).v;
      return py.v.length === b.length && py.v.every((x, i) => equal(x, b[i]!, opts, notes));
    }
    case "set": {
      const a = py.v.map(canonical).sort();
      const b = (ts as typeof py).v.map(canonical).sort();
      return a.length === b.length && a.every((x, i) => x === b[i]);
    }
    case "dict": {
      let b = (ts as typeof py).v;
      if (opts.d12) {
        const pyKeys = new Set(py.v.map(([k]) => numOf(k)));
        b = b.filter(([k, x]) => {
          const drop = x.t === "str" && x.v === "last_touch" && !pyKeys.has(numOf(k));
          if (drop) notes.d12++;
          return !drop;
        });
      }
      return py.v.length === b.length && py.v.every(([k, x], i) => equal(k, b[i]![0], opts, notes) && equal(x, b[i]![1], opts, notes));
    }
    default:
      return (py as { v: unknown }).v === (ts as { v: unknown }).v;
  }
}

export async function runPort(fn: string, args: Typed[]): Promise<Typed> {
  try {
    return await PORT[fn]!(args.map(decode));
  } catch (e) {
    return { t: "error", v: e instanceof Error ? e.name : "Error" };
  }
}

/** Replaces integral floats by text: "250.0" (PY's str) or "250" (the port's). */
function floatsAsText(e: Typed, py: boolean): Typed {
  if (isIntegralFloat(e)) return T.str(`${e.v}${py ? ".0" : ""}`);
  if (e.t === "list" || e.t === "tuple") return { t: e.t, v: e.v.map((x) => floatsAsText(x, py)) };
  if (e.t === "dict") return { t: "dict", v: e.v.map(([k, x]) => [k, floatsAsText(x, py)]) };
  return e;
}

/** Whether a case has an integral float argument, i.e. D6 may apply. */
export const hasIntegralFloat = (args: Typed[]): boolean =>
  args.some((e) => isIntegralFloat(e) || ((e.t === "list" || e.t === "tuple") && hasIntegralFloat(e.v)) || (e.t === "dict" && hasIntegralFloat(e.v.map(([, x]) => x))));

const isEmpty = (e: Typed) => e.t === "none" || (e.t === "str" && e.v === "");
function trimEnd(cells: Typed[]): Typed[] {
  let n = cells.length;
  while (n > 0 && isEmpty(cells[n - 1]!)) n--;
  return cells.slice(0, n);
}
/** `a` (without trailing empty cells) equals the start of `b`. */
const isPrefix = (a: Typed[], b: Typed[]) => trimEnd(a).length <= b.length && trimEnd(a).every((x, i) => equal(x, b[i]!));

type Table = { sheet: string; headers: Typed[]; body: Typed[][] };
const tables = (e: Typed): Table[] | null =>
  e.t !== "list"
    ? null
    : e.v.map((t) => {
        const [sheet, headers, , body] = (t as { v: Typed[] }).v as [{ v: string }, { v: Typed[] }, Typed, { v: { v: Typed[] }[] }];
        return { sheet: sheet.v, headers: headers.v, body: body.v.map((r) => r.v) };
      });

/** D17: every PY table is a top-left part of the port's table for the same sheet. */
function isInsidePort(py: Typed, ts: Typed): boolean {
  const p = tables(py);
  const t = tables(ts);
  return (
    p !== null &&
    t !== null &&
    p.every((a) => {
      const b = t.find((x) => x.sheet === a.sheet);
      return b !== undefined && isPrefix(a.headers, b.headers) && a.body.length <= b.body.length && a.body.every((r, i) => isPrefix(r, b.body[i]!));
    })
  );
}

export type Outcome = { status: "exact" | "deviation" | "mismatch"; d6: boolean; d17: boolean; d19: boolean; port: Typed } & Notes;

/** D19: the port reads a vice-president title as VP; PY's rule (port without D19) must give PY's answer. */
const D19_TITLE = /vice[\s-]*president/iu;

export async function evaluate(cs: Case, py: Typed): Promise<Outcome> {
  const port = await runPort(cs.fn, cs.args);
  const reader = cs.fn === "read_table_rows";
  const notes: Notes = { floatCells: 0, d12: 0 };
  const out = { d6: false, d17: false, d19: false, port };
  if (equal(py, port, { cells: reader, d12: reader || cs.fn === "map_headers" }, notes)) {
    return { ...out, ...notes, status: notes.floatCells || notes.d12 ? "deviation" : "exact" };
  }
  const none: Notes = { floatCells: 0, d12: 0 };
  if (cs.dev === "D6" && equal(py, await runPort(cs.fn, cs.args.map((a) => floatsAsText(a, true)))) && equal(port, await runPort(cs.fn, cs.args.map((a) => floatsAsText(a, false))))) {
    return { ...out, ...none, d6: true, status: "deviation" };
  }
  if (cs.fn === "seniority" && canonical(port) === canonical(T.str("VP / Director / Head")) && D19_TITLE.test(String((cs.args[0] as { v?: unknown }).v ?? "")) && equal(py, await runPort("seniority_py_compat", cs.args))) {
    return { ...out, ...none, d19: true, status: "deviation" };
  }
  if (cs.dev === "D17") {
    const file = (cs.args[0] as { v: string }).v;
    const reference = await runPort(cs.fn, [T.path(path.join(path.dirname(file), "dimension_correct.xlsx"))]);
    if (canonical(reference) === canonical(port) && isInsidePort(py, port)) return { ...out, ...none, d17: true, status: "deviation" };
  }
  return { ...out, ...none, status: "mismatch" };
}
