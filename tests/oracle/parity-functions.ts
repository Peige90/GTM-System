// pnpm parity:functions [--fuzz N] [--seed N] [--dump <file>]
// P-1: every ported function of src/domain vs the vendored gtm_merge.py on the
// same synthetic cases (tests/oracle/cases.ts), compared as typed values.
// Allowed differences are counted, never hidden: D6 (integral float prints
// without ".0") and D12 (the port maps Last touch headers; PY does not).
// Output goes through the redacting diagnostics printer (counts and labels);
// --dump writes the raw values of mismatches to a file for local debugging
// (inputs are synthetic, but nothing is printed to the terminal).
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { count, createDiagnostics, firstDiff, label, row } from "../../scripts/lib/diagnostics";
import { buildCases } from "./cases";
import { PORT } from "./port";
import { type OracleMeta, assertOracleVersion, runOracle } from "./python";
import { type Typed, decode, equal } from "./typed";

function flag(argv: string[], name: string): string | undefined {
  const i = argv.indexOf(name);
  return i === -1 ? undefined : argv[i + 1];
}

async function main(): Promise<number> {
  const argv = process.argv.slice(2);
  const d = createDiagnostics();
  const meta = JSON.parse(runOracle(["--mode=meta"])) as OracleMeta;
  assertOracleVersion(meta);
  const tmp = mkdtempSync(path.join(tmpdir(), "gtm-parity-"));
  try {
    const cases = await buildCases({ tmp, assigned: meta.assigned ?? [], fuzzPerFn: Number(flag(argv, "--fuzz") ?? 150), seed: Number(flag(argv, "--seed") ?? 20261220) });
    const casesFile = path.join(tmp, "cases.json");
    const outFile = path.join(tmp, "py-out.json");
    writeFileSync(casesFile, JSON.stringify(cases));
    runOracle(["--mode=functions", `--cases=${casesFile}`, `--out=${outFile}`]);
    const py = JSON.parse(readFileSync(outFile, "utf8")) as { results: Typed[] };
    if (py.results.length !== cases.length) throw new Error("oracle returned a different number of results");

    const perFn = new Map<string, { n: number; bad: number }>();
    const dump: unknown[] = [];
    let match = 0;
    let d6 = 0;
    let d12 = 0;
    let mismatch = 0;
    for (let i = 0; i < cases.length; i++) {
      const cs = cases[i]!;
      let ts: Typed;
      try {
        ts = await PORT[cs.fn]!(cs.args.map(decode));
      } catch (e) {
        ts = { t: "error", v: e instanceof Error ? e.name : "Error" };
      }
      const p = py.results[i]!;
      let dropped = 0;
      let ok = equal(p, ts, { d12: cs.fn === "map_headers" || cs.fn === "read_table_rows", onD12: () => dropped++ });
      if (!ok && cs.dev === "D6" && p.t === "str" && ts.t === "str" && p.v === `${ts.v}.0`) {
        ok = true;
        d6++;
      } else if (ok) {
        match++;
        if (dropped) d12++;
      }
      const stat = perFn.get(cs.fn) ?? { n: 0, bad: 0 };
      stat.n++;
      if (!ok) {
        stat.bad++;
        mismatch++;
        const pj = JSON.stringify(p);
        const tj = JSON.stringify(ts);
        d.line("mismatch", { fn: label(cs.fn), at: row(i + 1), pyLen: count([...pj].length), portLen: count([...tj].length), firstDiff: firstDiff(pj, tj) });
        dump.push({ case: i + 1, fn: cs.fn, args: cs.args, py: p, port: ts });
      }
      perFn.set(cs.fn, stat);
    }
    for (const [fn, st] of [...perFn].sort()) d.line("function", { fn: label(fn), cases: count(st.n), mismatches: count(st.bad) });
    d.line("parity_functions", { cases: count(cases.length), match: count(match), d6: count(d6), d12: count(d12), mismatches: count(mismatch) });
    const dumpFile = flag(argv, "--dump");
    if (dumpFile && dump.length) writeFileSync(dumpFile, JSON.stringify(dump, null, 1), { mode: 0o600 });
    return mismatch === 0 ? 0 : 1;
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

main().then(
  (code) => process.exit(code),
  (e: unknown) => {
    createDiagnostics().error("parity_functions_failed", e);
    process.exit(1);
  },
);
