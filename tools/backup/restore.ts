// Restore a backup into a NEW database on the local Postgres (plan M0.10, AC-19).
// It follows the runbook path: migrations first, then data only.
//   tsx tools/backup/restore.ts <path/to/gtm-YYYY-MM-DD-HHmm.dump>
// Needs GTM_LOCAL_RESTORE_URL = owner URL of a LOCAL server (localhost only),
// e.g. postgres://you@localhost:5432/postgres. Production is never a target here.
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { Pool } from "pg";
import { runMigrations } from "../../scripts/lib/migrate";
import { type Manifest, libpqEnv, repoLatestMigration, sha256File, tool } from "./lib";

function run(bin: string, args: string[], env: Record<string, string | undefined>): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { env: env as NodeJS.ProcessEnv, stdio: ["ignore", "inherit", "pipe"] });
    let err = "";
    child.stderr.on("data", (d) => (err += String(d)));
    child.on("error", reject);
    child.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`${bin} exited ${code}: ${err.trim().slice(0, 800)}`))));
  });
}

async function main() {
  const dump = process.argv[2];
  if (!dump || !dump.endsWith(".dump")) throw new Error("Usage: restore.ts <backup .dump file>");
  const manifest = JSON.parse(readFileSync(dump.replace(/\.dump$/, ".manifest.json"), "utf8")) as Manifest;

  if ((await sha256File(dump)) !== manifest.sha256) throw new Error("sha256 does not match the manifest: the file is damaged or not this backup.");
  const repoLatest = repoLatestMigration();
  if (manifest.latestMigration?.createdAt !== repoLatest) {
    throw new Error(`Backup was taken at migration ${manifest.latestMigration?.createdAt} but this checkout is at ${repoLatest}. Check out commit ${manifest.gitCommit} and run again.`);
  }

  const raw = process.env.GTM_LOCAL_RESTORE_URL;
  if (!raw) throw new Error("Set GTM_LOCAL_RESTORE_URL (owner URL of a local Postgres).");
  const admin = new URL(raw);
  if (!["localhost", "127.0.0.1"].includes(admin.hostname) || admin.search) throw new Error("Restore target must be a plain localhost URL.");

  const serverPool = new Pool({ connectionString: raw, max: 1 });
  const major = Number((await serverPool.query<{ n: string }>("SELECT current_setting('server_version_num') AS n")).rows[0]!.n) / 10000;
  if (Math.floor(major) < manifest.serverMajor) throw new Error(`Local Postgres ${Math.floor(major)} is older than the backup's server ${manifest.serverMajor}.`);
  // The manifest is not signed: accept only the exact file-name shape the backup tool writes.
  const m = /^gtm-(\d{4})-(\d{2})-(\d{2})-(\d{4})\.dump$/.exec(manifest.file);
  if (!m) throw new Error("Manifest file name is not a GTM backup name.");
  const dbName = `gtm_restore_${m[1]}_${m[2]}_${m[3]}_${m[4]}_${randomBytes(2).toString("hex")}`;
  await serverPool.query(`CREATE DATABASE ${dbName}`);
  for (const role of ["gtm_app", "gtm_backup"]) {
    const exists = await serverPool.query("SELECT 1 FROM pg_roles WHERE rolname = $1", [role]);
    if (!exists.rowCount) await serverPool.query(`CREATE ROLE ${role} NOLOGIN`);
  }
  await serverPool.end();

  const target = new URL(raw);
  target.pathname = `/${dbName}`;
  const pool = new Pool({ connectionString: target.toString(), max: 1 });
  try {
    await runMigrations(pool, "local");
    await pool.query("TRUNCATE gtm.app_meta");

    const pass = libpqEnv(
      { host: target.hostname, port: target.port || "5432", database: dbName, user: decodeURIComponent(target.username), password: decodeURIComponent(target.password) },
      false,
    );
    try {
    await run(tool("pg_restore"), [
      "--data-only", "--schema=gtm", "--single-transaction", "--exit-on-error", "--no-owner", "--no-privileges",
      `--host=${target.hostname}`, `--port=${target.port || "5432"}`, `--username=${decodeURIComponent(target.username)}`,
      `--dbname=${dbName}`, dump,
    ], pass.env);
    } finally {
      pass.cleanup();
    }

    const mismatches: string[] = [];
    for (const [table, expected] of Object.entries(manifest.rowCounts)) {
      const r = await pool.query<{ n: string }>(`SELECT count(*)::text AS n FROM gtm.${'"' + table.replace(/"/g, '""') + '"'}`);
      const got = Number(r.rows[0]!.n);
      if (got !== expected) mismatches.push(`${table}: ${got} ≠ ${expected}`);
    }
    if (mismatches.length) throw new Error(`Row counts differ from the manifest: ${mismatches.join(", ")}`);
    console.log(`Restored into local database ${dbName}: ${Object.keys(manifest.rowCounts).length} tables, row counts match the manifest.`);
  } finally {
    await pool.end();
  }
}

main().catch((err: unknown) => {
  console.error(`Restore FAILED: ${err instanceof Error ? err.message : "unknown error"}`);
  process.exitCode = 1;
});
