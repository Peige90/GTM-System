// G-PII in code (build plan §3.4, review G0a L2): customer data may only be
// written to production after the user recorded the G-PII choice FOR THAT
// DATABASE (~/.config/gtm/decisions.json, key `g-pii` with host + database;
// `pnpm setup:decide g-pii …`) AND
// `pnpm check:db --pre-pii` passed against the same production database in the
// same working session. check:db --pre-pii (gate G6) records its PASS in
// ~/.config/gtm/pre-pii-pass.json (mode 600): { result, at, host, database }.
// "Same session" = that PASS is younger than PRE_PII_MAX_AGE_MS and names the
// target's host and database (G3 reading of "cùng phiên"). Until G6 writes the
// record, every production write path refuses. Both files are read from their
// fixed paths: no environment variable can point the gate at another file.
import { closeSync, fstatSync, openSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { type Decisions, defaultDecisionsPath, readDecisions } from "./decisions";

export const PRE_PII_MAX_AGE_MS = 60 * 60 * 1000;

export function prePiiPassPath(): string {
  return path.join(homedir(), ".config", "gtm", "pre-pii-pass.json");
}

export type PrePiiPass = { result: "PASS"; at: string; host: string; database: string };

function readPass(file: string): PrePiiPass | null {
  let fd: number;
  try {
    fd = openSync(file, "r");
  } catch {
    return null;
  }
  try {
    const st = fstatSync(fd);
    const uid = process.getuid?.();
    if ((uid !== undefined && st.uid !== uid) || (st.mode & 0o777) !== 0o600) return null;
    const v = JSON.parse(readFileSync(fd, "utf8")) as Partial<PrePiiPass>;
    return v.result === "PASS" && typeof v.at === "string" && typeof v.host === "string" && typeof v.database === "string" ? (v as PrePiiPass) : null;
  } catch {
    return null;
  } finally {
    closeSync(fd);
  }
}

/** Throws (with what is missing, never a value) unless G-PII is recorded and a fresh pre-pii PASS names this database. */
export function assertPiiGate(target: { host: string; database: string }, deps: { decisions?: Decisions; passFile?: string; now?: Date } = {}): void {
  const d = deps.decisions ?? readDecisions(defaultDecisionsPath());
  if (!d.gPii) throw new Error("Refusing to write customer data to production: no G-PII decision recorded. Run pnpm setup:decide g-pii <RESET-DONE|SCOPED|ACCEPT-RISK> (build plan §3.4).");
  if (d.gPii.host !== target.host || d.gPii.database !== target.database) throw new Error("Refusing to write customer data to production: the G-PII decision was recorded for another database.");
  const pass = readPass(deps.passFile ?? prePiiPassPath());
  const now = (deps.now ?? new Date()).getTime();
  if (!pass) throw new Error("Refusing to write customer data to production: no pnpm check:db --pre-pii PASS on record. Run it first, in this session.");
  const age = now - Date.parse(pass.at);
  if (!(age >= 0 && age <= PRE_PII_MAX_AGE_MS)) throw new Error("Refusing to write customer data to production: the last check:db --pre-pii PASS is older than 60 minutes. Run it again.");
  if (pass.host !== target.host || pass.database !== target.database) throw new Error("Refusing to write customer data to production: the check:db --pre-pii PASS was for another database.");
}
