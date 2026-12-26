// pnpm parity:functions [--fuzz N] [--seed N] [--dump <file>]
// P-1: every ported function of src/domain vs the vendored gtm_merge.py on the
// same synthetic cases (tests/oracle/cases.ts), compared as typed values.
// The deviations registered in PLAN §3.4 (D6, D12, D17) are proved by rule in
// compare.ts and counted apart from exact matches: d6 = derived values, d6Reader*
// = files and cells where PY read a float and the port the equal number.
// Output goes through the redacting diagnostics printer (counts and labels);
// --dump writes the raw values of mismatches to a file for local debugging
// (inputs are synthetic, but nothing is printed to the terminal).
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { count, createDiagnostics, firstDiff, label, row } from "../../scripts/lib/diagnostics";
import { evaluate } from "./compare";
import { oracleRun } from "./oracle-run";
import { type OracleMeta, assertOracleVersion, runOracle } from "./python";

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
    const { cases, results } = await oracleRun(tmp, meta, { fuzzPerFn: Number(flag(argv, "--fuzz") ?? 150), seed: Number(flag(argv, "--seed") ?? 20261220) });

    const perFn = new Map<string, { n: number; bad: number }>();
    const dump: unknown[] = [];
    const n = { exact: 0, d6: 0, d6ReaderFiles: 0, d6ReaderCells: 0, d12: 0, d17: 0, d19: 0, mismatches: 0 };
    for (let i = 0; i < cases.length; i++) {
      const cs = cases[i]!;
      const o = await evaluate(cs, results[i]!);
      if (o.status === "exact") n.exact++;
      if (o.d6) n.d6++;
      if (o.floatCells) n.d6ReaderFiles++;
      n.d6ReaderCells += o.floatCells;
      if (o.d12) n.d12++;
      if (o.d17) n.d17++;
      if (o.d19) n.d19++;
      const stat = perFn.get(cs.fn) ?? { n: 0, bad: 0 };
      stat.n++;
      if (o.status === "mismatch") {
        stat.bad++;
        n.mismatches++;
        const pj = JSON.stringify(results[i]);
        const tj = JSON.stringify(o.port);
        d.line("mismatch", { fn: label(cs.fn), at: row(i + 1), pyLen: count([...pj].length), portLen: count([...tj].length), firstDiff: firstDiff(pj, tj) });
        dump.push({ case: i + 1, fn: cs.fn, args: cs.args, py: results[i], port: o.port });
      }
      perFn.set(cs.fn, stat);
    }
    for (const [fn, st] of [...perFn].sort()) d.line("function", { fn: label(fn), cases: count(st.n), mismatches: count(st.bad) });
    d.line("parity_functions", { cases: count(cases.length), ...Object.fromEntries(Object.entries(n).map(([k, v]) => [k, count(v)])) });
    const dumpFile = flag(argv, "--dump");
    if (dumpFile && dump.length) writeFileSync(dumpFile, JSON.stringify(dump, null, 1), { mode: 0o600 });
    return n.mismatches === 0 ? 0 : 1;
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
