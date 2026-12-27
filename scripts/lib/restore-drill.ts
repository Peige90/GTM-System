// P-11 restore drill (PLAN M0.10 "Dựng lại database", build plan G6) on a local
// Postgres, along the runbook path with the real tools:
//   1. a source database: migrations, the synthetic dataset, users (an admin, a
//      viewer, a pending and a disabled one, each with a session), data_version raised;
//   2. tools/backup/backup.ts --target local as gtm_backup (pg_dump, manifest with
//      counts from the same snapshot);
//   3. tools/backup/restore.ts into a NEW database (migrations, TRUNCATE app_meta,
//      pg_restore --data-only, counts and sha256 against the manifest);
//   4. scripts/post-rebuild.ts --target local --keep <admin> on the restored database;
//   5. checks: every table equals the source (live tokens excepted), exactly one
//      approved account and it is the admin, everyone else disabled + banned, no
//      session left, data_version above every value the source had, P-6 PASS.
// Synthetic data only. Needs pg_dump and pg_restore at least the server's major
// version; without them it fails at once with the install step (SETUP U6).
import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Pool } from "pg";
import { EXCLUDED_DATA, PG_TOOLS_HINT, tool } from "../../tools/backup/lib";
import { catalogChecks, failed, formatResults } from "./db-checks";
import { runMigrations } from "./migrate";
import { generateDataset } from "./synthetic/dataset";
import { assertSeedableDatabase, loadDataset } from "./synthetic/load";

const REPO = path.resolve(import.meta.dirname, "../..");

export type DrillOptions = {
  /** Owner (superuser) URL of a LOCAL server; the drill creates and drops its own databases there. */
  ownerUrl: string;
  /** Password of the gtm_backup role on that server (the backup connects as gtm_backup, like production). */
  backupPassword: string;
  /** BETTER_AUTH_SECRET for post-rebuild (any ≥ 32 characters here: no real failure counters exist). */
  authSecret: string;
  log?: (line: string) => void;
};

export type DrillReport = {
  tables: number;
  rows: number;
  usersBefore: number;
  approvedAfter: number;
  disabledAfter: number;
  sessionsAfter: number;
  dataVersionSource: number;
  dataVersionAfter: number;
  p6: string[];
  pgDump: string;
};

/** pg_dump and pg_restore present and new enough for the server, or a clear error naming the install step. */
export function drillTools(serverMajor: number, find: typeof tool = tool): { pgDump: string; pgRestore: string; version: string } {
  let pgDump: string;
  let pgRestore: string;
  try {
    pgDump = find("pg_dump");
    pgRestore = find("pg_restore");
  } catch (err) {
    throw new Error(`The restore drill needs pg_dump and pg_restore. ${err instanceof Error ? err.message : PG_TOOLS_HINT}`);
  }
  const version = execFileSync(pgDump, ["--version"], { encoding: "utf8" }).trim();
  const major = Number(/(\d+)(?:\.\d+)?/.exec(version.replace(/^\D+/, ""))?.[1]);
  if (!(major >= serverMajor)) throw new Error(`pg_dump is major ${major || "?"}, older than the server (${serverMajor}). ${PG_TOOLS_HINT}`);
  return { pgDump, pgRestore, version };
}

function run(script: string, args: string[], env: Record<string, string | undefined>): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--import", "tsx", path.join(REPO, script), ...args], { cwd: REPO, env: env as NodeJS.ProcessEnv, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => (out += String(d)));
    child.stderr.on("data", (d) => (err += String(d)));
    child.on("error", reject);
    child.on("close", (code) => (code === 0 ? resolve(out) : reject(new Error(`${script} exited ${code}: ${(err || out).trim().slice(0, 800)}`))));
  });
}

const withDb = (url: string, db: string, user?: { name: string; password: string }) => {
  const u = new URL(url);
  u.pathname = `/${db}`;
  if (user) {
    u.username = user.name;
    u.password = user.password;
  }
  return u.toString();
};

async function tableCounts(pool: Pool): Promise<Record<string, number>> {
  const tables = (await pool.query<{ t: string }>("SELECT tablename AS t FROM pg_tables WHERE schemaname = 'gtm' ORDER BY 1")).rows.map((r) => r.t);
  const out: Record<string, number> = {};
  for (const t of tables) out[t] = Number((await pool.query<{ n: string }>(`SELECT count(*)::text AS n FROM gtm."${t.replace(/"/g, '""')}"`)).rows[0]!.n);
  return out;
}

async function addUser(pool: Pool, email: string, role: "admin" | "viewer", status: "approved" | "pending" | "disabled"): Promise<void> {
  const { rows } = await pool.query<{ id: string }>(
    "INSERT INTO gtm.auth_user (name, email, role, status, banned, email_verified) VALUES ('Drill', $1, $2, $3, $4, true) RETURNING id",
    [email, role, status, status !== "approved"],
  );
  await pool.query("INSERT INTO gtm.auth_session (token, user_id, expires_at, updated_at) VALUES ($1, $2, now() + interval '1 day', now())", [randomBytes(16).toString("hex"), rows[0]!.id]);
}

export async function restoreDrill(opts: DrillOptions): Promise<DrillReport> {
  const log = opts.log ?? (() => {});
  const server = new URL(opts.ownerUrl);
  if (!["localhost", "127.0.0.1"].includes(server.hostname)) throw new Error("The restore drill runs on a local Postgres only (localhost / 127.0.0.1).");
  const admin = new Pool({ connectionString: opts.ownerUrl, max: 1 });
  const suffix = randomBytes(4).toString("hex");
  const srcDb = `gtm_drill_src_${suffix}`;
  let restoredDb: string | undefined;
  const home = await mkdtemp(path.join(tmpdir(), "gtm-drill-"));
  try {
    const serverMajor = Math.floor(Number((await admin.query<{ n: string }>("SELECT current_setting('server_version_num') AS n")).rows[0]!.n) / 10000);
    const tools = drillTools(serverMajor);
    log(`tools: ${tools.version}`);

    await admin.query(`CREATE DATABASE ${srcDb}`);
    const src = new Pool({ connectionString: withDb(opts.ownerUrl, srcDb), max: 1 });
    let before: Record<string, number>;
    let dataVersionSource: number;
    const adminEmail = `drill-admin-${suffix}@example.test`;
    try {
      await runMigrations(src, "test");
      const c = await src.connect();
      try {
        await c.query("BEGIN");
        await assertSeedableDatabase(c);
        await loadDataset(c, generateDataset({ today: "2026-12-27" }));
        await c.query("COMMIT");
      } catch (e) {
        await c.query("ROLLBACK");
        throw e;
      } finally {
        c.release();
      }
      await addUser(src, adminEmail, "admin", "approved");
      await addUser(src, `drill-admin2-${suffix}@example.test`, "admin", "approved");
      await addUser(src, `drill-viewer-${suffix}@example.test`, "viewer", "approved");
      await addUser(src, `drill-pending-${suffix}@example.test`, "viewer", "pending");
      await addUser(src, `drill-disabled-${suffix}@example.test`, "viewer", "disabled");
      await src.query("UPDATE gtm.app_meta SET data_version = data_version + 41 WHERE id = 1");
      dataVersionSource = Number((await src.query<{ v: string }>("SELECT data_version::text AS v FROM gtm.app_meta")).rows[0]!.v);
      before = await tableCounts(src);
    } finally {
      await src.end();
    }

    const childEnv = { PATH: process.env.PATH, HOME: home, GTM_PG_DUMP: tools.pgDump, GTM_PG_RESTORE: tools.pgRestore };
    await run("tools/backup/backup.ts", ["--target", "local"], { ...childEnv, GTM_LOCAL_BACKUP_URL: withDb(opts.ownerUrl, srcDb, { name: "gtm_backup", password: opts.backupPassword }) });
    const dumps = (await readdir(path.join(home, "GTM-backups"))).filter((f) => f.endsWith(".dump"));
    if (dumps.length !== 1) throw new Error(`expected one backup file, found ${dumps.length}`);
    log(`backup: ${dumps[0]}`);

    const restoreOut = await run("tools/backup/restore.ts", [path.join(home, "GTM-backups", dumps[0]!)], { ...childEnv, GTM_LOCAL_RESTORE_URL: opts.ownerUrl });
    restoredDb = /Restored into local database (gtm_restore_[a-z0-9_]+):/.exec(restoreOut)?.[1];
    if (!restoredDb) throw new Error("restore.ts did not report the restored database");
    log(`restore: ${restoreOut.trim()}`);

    const restoredUrl = withDb(opts.ownerUrl, restoredDb);
    const postOut = await run("scripts/post-rebuild.ts", ["--target", "local", "--keep", adminEmail], { ...childEnv, GTM_LOCAL_DATABASE_URL: restoredUrl, BETTER_AUTH_SECRET: opts.authSecret });
    log(`post-rebuild: ${postOut.trim().split("\n")[0]}`);

    const pool = new Pool({ connectionString: restoredUrl, max: 1 });
    try {
      const after = await tableCounts(pool);
      const diffs: string[] = [];
      for (const [t, n] of Object.entries(before)) {
        const excluded = (EXCLUDED_DATA as readonly string[]).includes(t);
        // post-rebuild adds its own user_audit rows (one per disabled account + one summary).
        if (t === "user_audit") continue;
        const want = excluded ? 0 : n;
        if (after[t] !== want) diffs.push(`${t}: ${after[t]} ≠ ${want}`);
      }
      if (diffs.length) throw new Error(`restored tables differ from the source: ${diffs.join(", ")}`);
      const users = (await pool.query<{ email: string; role: string; status: string; banned: boolean }>("SELECT email, role, status, banned FROM gtm.auth_user")).rows;
      const approved = users.filter((u) => u.status === "approved");
      if (approved.length !== 1 || approved[0]!.email !== adminEmail || approved[0]!.role !== "admin" || approved[0]!.banned) {
        throw new Error(`post-rebuild must leave exactly one approved account, the kept admin (found ${approved.length})`);
      }
      const others = users.filter((u) => u.email !== adminEmail);
      if (others.some((u) => u.status !== "disabled" || !u.banned)) throw new Error("post-rebuild left another account usable");
      const sessions = Number((await pool.query<{ n: string }>("SELECT count(*)::text AS n FROM gtm.auth_session")).rows[0]!.n);
      const dataVersionAfter = Number((await pool.query<{ v: string }>("SELECT data_version::text AS v FROM gtm.app_meta")).rows[0]!.v);
      if (!(dataVersionAfter > dataVersionSource)) throw new Error(`data_version ${dataVersionAfter} is not above the source's ${dataVersionSource}`);
      const ownerRole = (await pool.query<{ u: string }>("SELECT current_user AS u")).rows[0]!.u;
      const p6 = await catalogChecks(async (text, params) => (await pool.query(text, params)).rows, { ownerRole });
      if (failed(p6).length) throw new Error(`P-6 fails on the restored database: ${formatResults(failed(p6)).join("; ")}`);
      return {
        tables: Object.keys(after).length,
        rows: Object.values(before).reduce((a, b) => a + b, 0),
        usersBefore: before.auth_user ?? 0,
        approvedAfter: approved.length,
        disabledAfter: others.length,
        sessionsAfter: sessions,
        dataVersionSource,
        dataVersionAfter,
        p6: formatResults(p6),
        pgDump: tools.version,
      };
    } finally {
      await pool.end();
    }
  } finally {
    for (const db of [srcDb, restoredDb]) if (db) await admin.query(`DROP DATABASE IF EXISTS ${db} WITH (FORCE)`).catch(() => {});
    await admin.end();
    await rm(home, { recursive: true, force: true });
  }
}
