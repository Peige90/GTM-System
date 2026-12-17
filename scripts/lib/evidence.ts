// Evidence logs for production steps (setup plan §7 Observability): doctor
// output, gate M0.11 log, check-db, canary, backups. They live in
// ~/GTM-evidence/ (mode 700, files 600), never in the repo. Never pass secrets.
import { appendFileSync, chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

/** ~/GTM-evidence, or GTM_EVIDENCE_DIR (tests point it at a temp dir). */
export function defaultEvidenceDir(): string {
  return process.env.GTM_EVIDENCE_DIR || path.join(homedir(), "GTM-evidence");
}

function ensureDir(dir: string): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
}

export function timestamp(d = new Date()): string {
  return d.toISOString().replace(/[:.]/g, "-");
}

/** Write a new evidence file `<name>-<timestamp>.log`; returns its path. */
export function writeEvidence(name: string, lines: string[], dir: string = defaultEvidenceDir()): string {
  if (!/^[a-z0-9][a-z0-9.-]*$/.test(name)) throw new Error("invalid evidence name");
  ensureDir(dir);
  const file = path.join(dir, `${name}-${timestamp()}.log`);
  writeFileSync(file, lines.join("\n") + "\n", { mode: 0o600 });
  return file;
}

/** Append one timestamped line to `<name>.log` (e.g. backup history). */
export function appendEvidence(name: string, line: string, dir: string = defaultEvidenceDir()): string {
  if (!/^[a-z0-9][a-z0-9.-]*$/.test(name)) throw new Error("invalid evidence name");
  ensureDir(dir);
  const file = path.join(dir, `${name}.log`);
  appendFileSync(file, `${new Date().toISOString()} ${line}\n`, { mode: 0o600 });
  chmodSync(file, 0o600);
  return file;
}
