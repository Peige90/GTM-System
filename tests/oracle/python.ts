// Locating and calling the Python 3.9 oracle (tests/oracle/run_engine.py).
// Fail, never skip: a wrong Python or Unicode version is an error (P-1).
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

export const RUN_ENGINE = path.join(import.meta.dirname, "run_engine.py");

/** GTM_ORACLE_PYTHON, else the local venv (tests/oracle/README.md), else python3. */
export function oraclePython(): string {
  if (process.env.GTM_ORACLE_PYTHON) return process.env.GTM_ORACLE_PYTHON;
  const venv = path.join(homedir(), ".venvs/gtm-oracle/bin/python");
  return existsSync(venv) ? venv : "python3";
}

/** `showStderr`: synthetic inputs only (parity:synthetic), to see a Python traceback; never with real data. */
export function runOracle(args: string[], opts: { showStderr?: boolean } = {}): string {
  const r = spawnSync(oraclePython(), [RUN_ENGINE, ...args], { encoding: "utf8", maxBuffer: 512 * 1024 * 1024, env: { ...process.env, PYTHONIOENCODING: "utf-8" } });
  if (r.error) throw new Error(`oracle python could not start (${r.error.name})`);
  if (r.status !== 0) {
    if (opts.showStderr) process.stderr.write(r.stderr ?? "");
    const last = (r.stderr ?? "").trim().split("\n").at(-1) ?? "";
    // Exception class only: the oracle runs on synthetic inputs, but keep stderr short.
    throw new Error(`oracle exited with ${r.status}: ${last.split(":")[0]}`);
  }
  return r.stdout;
}

export type OracleMeta = { python: string; unidata: string; assigned?: [number, number][] };

/** Python 3.9 with Unicode 13.0.0 (the versions gtm_merge.py runs on), or throws. */
export function assertOracleVersion(meta: OracleMeta): void {
  if (!meta.python.startsWith("3.9.") || meta.unidata !== "13.0.0") throw new Error(`oracle must be Python 3.9 / Unicode 13.0.0, got ${meta.python} / ${meta.unidata}`);
}
