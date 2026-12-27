// Shared helpers for the Mac backup/restore tools (plan M0.10). No secrets here.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, createReadStream, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

export const REPO_ROOT = path.resolve(import.meta.dirname, "../..");
export const BACKUP_DIR = path.join(process.env.HOME ?? "", "GTM-backups");
export const KEEP = 12;
export const STALE_DAYS = 8;

/** Tables whose data is not backed up: live tokens and counters, no restore value. */
export const EXCLUDED_DATA = ["auth_session", "auth_verification", "auth_rate_limit", "auth_failures", "auth_trusted_ips"] as const;

export type Manifest = {
  createdAt: string;
  file: string;
  sha256: string;
  rowCounts: Record<string, number>;
  latestMigration: { hash: string; createdAt: number } | null;
  gitCommit: string | null;
  pgDumpVersion: string;
  serverVersion: string;
  serverMajor: number;
};

export function sha256File(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const h = createHash("sha256");
    createReadStream(file)
      .on("data", (d) => h.update(d))
      .on("error", reject)
      .on("end", () => resolve(h.digest("hex")));
  });
}

/** What to do when a Postgres client tool is missing (SETUP phase 1, U6): Homebrew, or Postgres.app (no sudo). */
export const PG_TOOLS_HINT =
  "Install libpq / postgresql@17: brew install libpq postgresql@17, or Postgres.app from postgresapp.com dragged to Applications (SETUP U6).";

export type PgTool = "pg_dump" | "pg_restore" | "psql";

/**
 * The one list of places a Postgres client tool may live, in order: GTM_<TOOL> (tests, CI), Homebrew libpq and
 * postgresql@17 (Apple silicon and Intel prefixes), then Postgres.app in /Applications and ~/Applications
 * (its `latest` link points at the newest bundled major). Used by the backup and restore tools, the P-11
 * drill, migrate-excel's backup step and setup:doctor.
 */
export function pgToolCandidates(name: PgTool, env: Record<string, string | undefined> = process.env, home: string = env.HOME ?? ""): string[] {
  return [
    env[`GTM_${name.toUpperCase()}`],
    `/opt/homebrew/opt/libpq/bin/${name}`,
    `/usr/local/opt/libpq/bin/${name}`,
    `/opt/homebrew/opt/postgresql@17/bin/${name}`,
    `/usr/local/opt/postgresql@17/bin/${name}`,
    `/Applications/Postgres.app/Contents/Versions/latest/bin/${name}`,
    ...(home ? [path.join(home, "Applications/Postgres.app/Contents/Versions/latest/bin", name)] : []),
  ].filter((p): p is string => !!p);
}

/** The first candidate that runs `--version`, or null. `runs` is injectable for tests. */
export function findPgTool(name: PgTool, opts: { env?: Record<string, string | undefined>; runs?: (bin: string) => boolean } = {}): string | null {
  const runs =
    opts.runs ??
    ((bin: string) => {
      try {
        execFileSync(bin, ["--version"], { stdio: "ignore" });
        return true;
      } catch {
        return false;
      }
    });
  return pgToolCandidates(name, opts.env).find(runs) ?? null;
}

export function tool(name: PgTool): string {
  const found = findPgTool(name);
  if (found) return found;
  throw new Error(`${name} not found. ${PG_TOOLS_HINT}`);
}

export function toolVersion(bin: string): string {
  return execFileSync(bin, ["--version"], { encoding: "utf8" }).trim();
}

export function gitCommit(): string | null {
  try {
    return execFileSync("git", ["-C", REPO_ROOT, "rev-parse", "HEAD"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return null;
  }
}

/** Latest migration of the checked-out repo, as drizzle records it (`when` = created_at). */
export function repoLatestMigration(): number {
  const journal = JSON.parse(readFileSync(path.join(REPO_ROOT, "drizzle/meta/_journal.json"), "utf8")) as {
    entries: Array<{ when: number }>;
  };
  return Math.max(...journal.entries.map((e) => e.when));
}

export function notify(message: string): void {
  if (process.platform !== "darwin") return;
  try {
    execFileSync("osascript", ["-e", `display notification ${JSON.stringify(message)} with title "GTM backup"`], { stdio: "ignore" });
  } catch {
    /* notification is best effort */
  }
}

export function fileVaultOn(): boolean {
  if (process.platform !== "darwin") return false;
  try {
    execFileSync("fdesetup", ["isactive"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

/**
 * libpq environment for pg_dump / pg_restore. The password goes into a
 * temporary PGPASSFILE (mode 0600) instead of PGPASSWORD, so other processes of
 * the same user cannot read it from the environment. Call cleanup() afterwards.
 */
export function libpqEnv(
  conn: { host: string; port: number | string; database: string; user: string; password: string },
  tls: boolean,
): { env: Record<string, string | undefined>; cleanup: () => void } {
  const dir = mkdtempSync(path.join(tmpdir(), "gtm-pgpass-"));
  chmodSync(dir, 0o700);
  const file = path.join(dir, "pgpass");
  const esc = (v: string) => v.replace(/\\/g, "\\\\").replace(/:/g, "\\:");
  writeFileSync(file, `${esc(conn.host)}:${conn.port}:${esc(conn.database)}:${esc(conn.user)}:${esc(conn.password)}\n`, { mode: 0o600 });
  const env: Record<string, string | undefined> = { PATH: process.env.PATH, HOME: process.env.HOME, PGPASSFILE: file };
  if (tls) {
    env.PGSSLMODE = "verify-full";
    env.PGSSLROOTCERT = "system";
    env.PGCHANNELBINDING = "require";
  }
  return { env, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}
