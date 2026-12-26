// pnpm migrate:dry-run-real — PII touchpoint (b) of the build plan (G3): the
// real workbook through migrate-excel's preflight and a dry run, into a
// TEMPORARY local Postgres under ~/gtm-oracle-real/tmp/, deleted before exit.
//   - refuses unless FileVault is on (`fdesetup status`);
//   - prints counts and code labels only (scripts/lib/diagnostics.ts); Postgres
//     server messages are never printed (they can quote values);
//   - a non-zero blocking preflight count stops before loading (exit 2);
//   - the temporary database directory is removed and checked gone (exit 1 if not).
// GTM_ORACLE_REAL_DIR points it at another directory: only the PII canary
// (tests/oracle/canary-migrate-real.ts) does that, with a synthetic marker
// workbook; FileVault is then not required.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { homedir } from "node:os";
import path from "node:path";
import { randomBytes } from "node:crypto";
import EmbeddedPostgres from "embedded-postgres";
import { Pool } from "pg";
import { count, createDiagnostics, label } from "./lib/diagnostics";
import { runMigrations } from "./lib/migrate";
import { PINNED_COUNTS, PINNED_WORKBOOK_SHA, blockingCount, migrateWorkbook, preflight, printCounts, readWorkbook } from "./lib/migrate-excel-core";

// embedded-postgres' exit hooks overwrite the exit code (tests/support/test-db.ts): drop them.
const emitter = process as unknown as NodeJS.EventEmitter;
for (const ev of ["beforeExit", "exit"]) {
  for (const l of emitter.listeners(ev) as ((...a: unknown[]) => unknown)[]) {
    const src = Function.prototype.toString.call(l);
    if (src.includes("eventFilters") && src.includes("exit(")) emitter.removeListener(ev, l);
  }
}

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const srv = createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const a = srv.address();
      srv.close(() => (a && typeof a === "object" ? resolve(a.port) : reject(new Error("no port"))));
    });
  });

async function main(): Promise<number> {
  const canary = Boolean(process.env.GTM_ORACLE_REAL_DIR);
  const root = process.env.GTM_ORACLE_REAL_DIR || path.join(homedir(), "gtm-oracle-real");
  const d = createDiagnostics({ evidenceName: "migrate-real-dry-run" });
  if (!canary) {
    let fv = "";
    try {
      fv = execFileSync("/usr/bin/fdesetup", ["status"], { encoding: "utf8" });
    } catch {
      fv = "";
    }
    if (!/FileVault is On/.test(fv)) {
      d.line("refused", { reason: label("filevault_off") });
      return 1;
    }
    d.line("filevault", { on: label("yes") });
  }
  const workbook = path.join(root, "GTM_Prospect_Database.xlsx");
  if (!existsSync(workbook)) {
    d.line("refused", { reason: label("workbook_missing") });
    return 1;
  }
  const buf = readFileSync(workbook);
  const pinned = createHash("sha256").update(buf).digest("hex") === PINNED_WORKBOOK_SHA;
  if (!pinned && !canary) {
    d.line("refused", { reason: label("source_mismatch") });
    return 1;
  }
  d.line("source", { sha: label(pinned ? "match" : "canary") });

  const wb = await readWorkbook(buf);
  const pre = preflight(wb);
  printCounts(d, "preflight", pre, { count, label });
  d.line("preflight_total", { blocking: count(blockingCount(pre)) });
  if (blockingCount(pre) > 0) {
    d.line("stopped", { reason: label("preflight_blocking") });
    d.saveEvidence();
    return 2;
  }

  const base = path.join(root, "tmp");
  mkdirSync(base, { recursive: true, mode: 0o700 });
  chmodSync(base, 0o700);
  const dir = mkdtempSync(path.join(base, "pg-"));
  chmodSync(dir, 0o700);
  const port = await freePort();
  const password = randomBytes(18).toString("hex");
  let pgErrors = 0;
  const pg = new EmbeddedPostgres({
    databaseDir: path.join(dir, "data"),
    port,
    user: "gtm_owner",
    password,
    authMethod: "scram-sha-256",
    persistent: false,
    initdbFlags: ["--encoding=UTF8"],
    onLog: () => {},
    onError: () => {
      pgErrors++;
    },
  });
  let code = 0;
  try {
    await pg.initialise();
    await pg.start();
    await pg.createDatabase("gtm_dry_run");
    const pool = new Pool({ connectionString: `postgres://gtm_owner:${password}@127.0.0.1:${port}/gtm_dry_run`, max: 1 });
    pool.on("error", () => {
      pgErrors++;
    });
    try {
      await runMigrations(pool, "local");
      const client = await pool.connect();
      try {
        const r = await migrateWorkbook(client, wb, { dryRun: true, at: new Date(), expected: pinned ? { ...PINNED_COUNTS } : undefined });
        printCounts(d, "loaded", r.counts, { count, label });
        printCounts(d, "normalization", r.normalization, { count, label });
        printCounts(d, "check_failed", Object.fromEntries(Object.entries(r.checks).filter(([, v]) => v)), { count, label });
        d.line("result", { ok: label(r.ok ? "pass" : "fail"), dryRun: label("yes") });
        code = r.ok ? 0 : 3;
      } finally {
        client.release();
      }
    } finally {
      await pool.end();
    }
  } catch (e) {
    d.error("dry_run_failed", e);
    code = 1;
  } finally {
    try {
      await pg.stop();
    } catch {
      pgErrors++;
    }
    rmSync(dir, { recursive: true, force: true });
    const gone = !existsSync(dir);
    d.line("tmp_deleted", { gone: label(gone ? "yes" : "no"), serverErrors: count(pgErrors) });
    if (!gone) code = 1;
    d.saveEvidence();
  }
  return code;
}

main().then(
  (c) => {
    process.exitCode = c;
  },
  (e: unknown) => {
    createDiagnostics().error("dry_run_failed", e);
    process.exitCode = 1;
  },
);
