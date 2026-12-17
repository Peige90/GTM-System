// User decisions recorded on the Mac (build plan §3.2): ~/.config/gtm/decisions.json,
// mode 600, owned by the user. Holds no secrets. GTM_DECISIONS_FILE overrides the
// path (tests). The doctor reads it to grade the Neon integration variables.
import { randomBytes } from "node:crypto";
import { chmodSync, closeSync, fstatSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

export const INTEGRATION_SCOPES = ["production-only", "all-envs-accepted"] as const;
export type IntegrationScope = (typeof INTEGRATION_SCOPES)[number];

export type Decisions = {
  integrationScope?: { value: IntegrationScope; decidedAt: string };
};

function defaultDir(): string {
  return path.join(homedir(), ".config", "gtm");
}

export function decisionsPath(): string {
  return process.env.GTM_DECISIONS_FILE || path.join(defaultDir(), "decisions.json");
}

/** `{}` when the file does not exist yet. Refuses a file not owned by this user, not mode 600, or malformed. */
export function readDecisions(file: string = decisionsPath()): Decisions {
  let fd: number;
  try {
    fd = openSync(file, "r");
  } catch {
    return {};
  }
  try {
    const st = fstatSync(fd);
    const uid = process.getuid?.();
    if (uid !== undefined && st.uid !== uid) throw new Error(`${file} must be owned by you.`);
    if ((st.mode & 0o777) !== 0o600) throw new Error(`${file} must have mode 600. Run: chmod 600 ${file}`);
    let data: unknown;
    try {
      data = JSON.parse(readFileSync(fd, "utf8"));
    } catch {
      throw new Error(`${file} is not valid JSON. Record the decision again with pnpm setup:decide.`);
    }
    const scope = (data as Decisions | null)?.integrationScope;
    if (scope !== undefined && (!INTEGRATION_SCOPES.includes(scope.value) || typeof scope.decidedAt !== "string")) {
      throw new Error(`${file}: integrationScope is invalid. Record it again with pnpm setup:decide.`);
    }
    return scope ? { integrationScope: scope } : {};
  } finally {
    closeSync(fd);
  }
}

export function recordIntegrationScope(value: string, file: string = decisionsPath(), now = new Date()): Decisions {
  if (!(INTEGRATION_SCOPES as readonly string[]).includes(value)) {
    throw new Error(`integration-scope must be one of: ${INTEGRATION_SCOPES.join(", ")}.`);
  }
  const next: Decisions = { ...readDecisions(file), integrationScope: { value: value as IntegrationScope, decidedAt: now.toISOString() } };
  const dir = path.dirname(file);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  // ~/.config/gtm also holds prod.env: keep it private. (An overridden path's directory is left alone.)
  if (path.resolve(dir) === path.resolve(defaultDir())) chmodSync(dir, 0o700);
  // Random name + exclusive create: never follows or reuses a file someone planted at the temp path.
  const tmp = path.join(dir, `.decisions-${randomBytes(8).toString("hex")}.tmp`);
  try {
    writeFileSync(tmp, JSON.stringify(next, null, 2) + "\n", { mode: 0o600, flag: "wx" });
    chmodSync(tmp, 0o600);
    renameSync(tmp, file);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw err;
  }
  return next;
}
