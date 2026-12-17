// Weekly / pre-change backup of the gtm schema (plan M0.10).
//   production: tsx tools/backup/backup.ts --target production
//   self-test:  tsx tools/backup/backup.ts --target local   (GTM_LOCAL_BACKUP_URL, localhost only, no FileVault check)
//   freshness:  tsx tools/backup/backup.ts --check-fresh
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { Client, type ClientConfig } from "pg";
import { appendEvidence } from "../../scripts/lib/evidence";
import { KEYCHAIN, assertProductionPrefix, keychainPassword } from "../../scripts/lib/keychain";
import { loadProdEnv } from "../../scripts/lib/prod-env";
import {
  BACKUP_DIR, EXCLUDED_DATA, KEEP, STALE_DAYS, type Manifest,
  fileVaultOn, gitCommit, libpqEnv, notify, sha256File, tool, toolVersion,
} from "./lib";

type Conn = { host: string; port: number; user: string; database: string; password: string; tls: boolean };

function connection(target: string): Conn {
  if (target === "production") {
    assertProductionPrefix();
    const h = loadProdEnv();
    return { host: h.directHost, port: 5432, user: "gtm_backup", database: h.database, password: keychainPassword(KEYCHAIN.backup), tls: true };
  }
  if (target === "local") {
    const raw = process.env.GTM_LOCAL_BACKUP_URL;
    if (!raw) throw new Error("Set GTM_LOCAL_BACKUP_URL for --target local.");
    const u = new URL(raw);
    if (!["localhost", "127.0.0.1"].includes(u.hostname) || u.search) throw new Error("--target local must be a plain localhost URL.");
    return { host: u.hostname, port: Number(u.port || 5432), user: decodeURIComponent(u.username), database: u.pathname.slice(1), password: decodeURIComponent(u.password), tls: false };
  }
  throw new Error("Use --target production or --target local.");
}

function stamp(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
}

function runPgDump(bin: string, args: string[], env: Record<string, string | undefined>): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { env: env as NodeJS.ProcessEnv, stdio: ["ignore", "ignore", "pipe"] });
    let err = "";
    child.stderr.on("data", (d) => (err += String(d)));
    child.on("error", reject);
    child.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`pg_dump exited ${code}: ${err.trim().slice(0, 500)}`))));
  });
}

function backups(): string[] {
  if (!existsSync(BACKUP_DIR)) return [];
  return readdirSync(BACKUP_DIR).filter((f) => /^gtm-\d{4}-\d{2}-\d{2}-\d{4}\.dump$/.test(f)).sort();
}

function prune(): void {
  const all = backups();
  for (const f of all.slice(0, Math.max(0, all.length - KEEP))) {
    rmSync(path.join(BACKUP_DIR, f), { force: true });
    rmSync(path.join(BACKUP_DIR, f.replace(/\.dump$/, ".manifest.json")), { force: true });
  }
}

function checkFresh(): void {
  const all = backups();
  const newest = all.at(-1);
  const ageDays = newest ? (Date.now() - statSync(path.join(BACKUP_DIR, newest)).mtimeMs) / 86_400_000 : Infinity;
  if (ageDays > STALE_DAYS) {
    const msg = newest ? `Newest GTM backup is ${Math.floor(ageDays)} days old. Run Backup_GTM.command.` : "No GTM backup found. Run Backup_GTM.command.";
    notify(msg);
    console.log(msg);
    process.exitCode = 1;
  } else {
    console.log(`Newest backup ${newest} is ${ageDays.toFixed(1)} days old.`);
  }
}

async function backup(target: string): Promise<void> {
  if (target === "production" && !fileVaultOn()) {
    throw new Error("FileVault is off. Turn it on before backing up customer data (plan U2).");
  }
  const c = connection(target);
  const pgDump = tool("pg_dump");
  const config: ClientConfig = {
    host: c.host, port: c.port, user: c.user, database: c.database, password: c.password,
    ssl: c.tls ? { rejectUnauthorized: true, servername: c.host } : false,
    enableChannelBinding: c.tls,
  };
  const client = new Client(config);
  await client.connect();
  try {
    const exists = await client.query<{ ok: boolean }>("SELECT to_regnamespace('gtm') IS NOT NULL AS ok");
    if (!exists.rows[0]!.ok) {
      console.log("Schema gtm does not exist yet (before the first migration): nothing to back up, skipping.");
      if (target === "production") appendEvidence("backup", "skipped: schema gtm does not exist yet");
      return;
    }

    // Counts and the dump must see the same data: one REPEATABLE READ snapshot.
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const snap = (await client.query<{ id: string }>("SELECT pg_export_snapshot() AS id")).rows[0]!.id;
    const tables = (await client.query<{ t: string }>("SELECT tablename AS t FROM pg_tables WHERE schemaname = 'gtm' ORDER BY 1")).rows.map((r) => r.t);
    const rowCounts: Record<string, number> = {};
    for (const t of tables) {
      if ((EXCLUDED_DATA as readonly string[]).includes(t)) continue;
      const r = await client.query<{ n: string }>(`SELECT count(*)::text AS n FROM gtm.${client.escapeIdentifier(t)}`);
      rowCounts[t] = Number(r.rows[0]!.n);
    }
    const mig = await client.query<{ hash: string; created_at: string }>(
      "SELECT hash, created_at::text FROM drizzle.__drizzle_migrations ORDER BY created_at DESC LIMIT 1",
    );
    const server = await client.query<{ v: string; n: string }>("SELECT current_setting('server_version') AS v, current_setting('server_version_num') AS n");

    mkdirSync(BACKUP_DIR, { recursive: true, mode: 0o700 });
    chmodSync(BACKUP_DIR, 0o700);
    try {
      execFileSync("tmutil", ["addexclusion", BACKUP_DIR], { stdio: "ignore" });
    } catch {
      /* not on macOS or no Time Machine: nothing to exclude from */
    }
    const base = `gtm-${stamp()}`;
    const dumpFile = path.join(BACKUP_DIR, `${base}.dump`);
    const args = [
      "--format=custom", "--schema=gtm", `--snapshot=${snap}`, "--no-password",
      `--host=${c.host}`, `--port=${c.port}`, `--username=${c.user}`, `--dbname=${c.database}`,
      ...EXCLUDED_DATA.map((t) => `--exclude-table-data=gtm.${t}`),
      `--file=${dumpFile}`,
    ];
    const pass = libpqEnv({ host: c.host, port: c.port, database: c.database, user: c.user, password: c.password }, c.tls);
    try {
      await runPgDump(pgDump, args, pass.env);
    } finally {
      pass.cleanup();
    }
    await client.query("COMMIT");
    chmodSync(dumpFile, 0o600);

    const manifest: Manifest = {
      createdAt: new Date().toISOString(),
      file: path.basename(dumpFile),
      sha256: await sha256File(dumpFile),
      rowCounts,
      latestMigration: mig.rows[0] ? { hash: mig.rows[0].hash, createdAt: Number(mig.rows[0].created_at) } : null,
      gitCommit: gitCommit(),
      pgDumpVersion: toolVersion(pgDump),
      serverVersion: server.rows[0]!.v,
      serverMajor: Math.floor(Number(server.rows[0]!.n) / 10000),
    };
    const manifestFile = path.join(BACKUP_DIR, `${base}.manifest.json`);
    writeFileSync(manifestFile, JSON.stringify(manifest, null, 2) + "\n", { mode: 0o600 });
    prune();
    if (target === "production") {
      appendEvidence("backup", `ok ${manifest.file} sha256=${manifest.sha256} tables=${tables.length} migration=${manifest.latestMigration?.createdAt ?? "none"}`);
    }
    console.log(`Backup written: ${dumpFile} (${Object.values(rowCounts).reduce((a, b) => a + b, 0)} rows in ${tables.length} tables)`);
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    await client.end();
  }
}

async function main() {
  const argv = process.argv.slice(2);
  if (argv.includes("--check-fresh")) return checkFresh();
  const i = argv.indexOf("--target");
  await backup(i === -1 ? "" : (argv[i + 1] ?? ""));
}

main().catch((err: unknown) => {
  const msg = err instanceof Error ? err.message : "backup failed";
  console.error(`Backup FAILED: ${msg}`);
  notify(`Backup FAILED: ${msg.slice(0, 120)}`);
  process.exitCode = 1;
});
