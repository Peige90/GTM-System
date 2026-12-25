// Builds the P-1 cases in `dir`, runs them through the vendored PY once, and
// leaves cases.json, py-out.json and the generated input files there.
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { buildCases } from "./cases";
import { type OracleMeta, runOracle } from "./python";
import type { Case, Typed } from "./typed";

export async function oracleRun(dir: string, meta: OracleMeta, opts: { fuzzPerFn: number; seed: number }): Promise<{ cases: Case[]; results: Typed[] }> {
  const cases = await buildCases({ tmp: dir, assigned: meta.assigned ?? [], ...opts });
  const casesFile = path.join(dir, "cases.json");
  const outFile = path.join(dir, "py-out.json");
  writeFileSync(casesFile, JSON.stringify(cases));
  runOracle(["--mode=functions", `--cases=${casesFile}`, `--out=${outFile}`]);
  const { results } = JSON.parse(readFileSync(outFile, "utf8")) as { results: Typed[] };
  if (results.length !== cases.length) throw new Error("oracle returned a different number of results");
  return { cases, results };
}
