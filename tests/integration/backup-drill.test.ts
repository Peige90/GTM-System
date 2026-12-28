// P-11 / AC-19 restore drill with the app-written, encrypted backup (user decision 27/12:
// no pg_dump; daily Vercel Cron → private Blob store, mocked here by memoryStore — no
// network). Source: a real-size synthetic database loaded by migrate-excel, then app
// activity (notes, tags, a status change, a review decision), goals, users with sessions
// and audit rows, failure counters. Path: runDailyBackup as gtm_backup → encrypted file
// in the store → decrypt with the private key → restore into a FRESH empty database
// (a new embedded cluster locally, a new database on the CI server) → every table equal
// to the source row for row (live-token tables empty) → post-rebuild → smoke (P-6,
// AC-6, counts) → check-invariants. Then mutations of the backup must be refused and
// leave the target empty. Synthetic data only.
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import EmbeddedPostgres from "embedded-postgres";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { invariantReport } from "../../scripts/lib/invariants";
import { migrateWorkbook, readWorkbook } from "../../scripts/lib/migrate-excel-core";
import { runMigrations } from "../../scripts/lib/migrate";
import { postRebuild } from "../../scripts/lib/post-rebuild-core";
import { RestoreRefused, restoreBackup } from "../../scripts/lib/backup-restore";
import { seedGoals } from "../../scripts/lib/seed-goals-core";
import { failed } from "../../scripts/lib/db-checks";
import { dbSmoke } from "../../scripts/lib/smoke-core";
import { generateDataset } from "../../scripts/lib/synthetic/dataset";
import { syntheticWorkbookBuffer } from "../../scripts/lib/synthetic/workbook";
import { runDailyBackup } from "@/server/backup/daily";
import { decryptBackup, encryptBackup, generateBackupKeyPair, generateSigningKeyPair } from "@/server/backup/envelope";
import { type Backup, EXCLUDED_DATA, SESSION_SETTINGS, backupDatabase, exportTable, listTables, parseBackup, sha256 } from "@/server/backup/logical";
import { BACKUP_PREFIX, memoryStore } from "@/server/backup/store";
import { createDb } from "@/server/db/safe-db";
import { createEntry } from "@/server/services/notes";
import { setStatus } from "@/server/services/records";
import { bulkTag } from "@/server/services/tags";
import { freePort } from "../support/test-db";
import { serviceCtx } from "../support/business-fixture";
import { dropDatabaseWhenIdle } from "../support/drop-db";

const ROOT = path.resolve(import.meta.dirname, "../..");
const suffix = randomBytes(4).toString("hex");
const srcDb = `gtm_bk_src_${suffix}`;
const admin = new Pool({ connectionString: inject("ownerUrl"), max: 1 });
const url = (base: string, db: string, user?: { name: string; password: string }) => {
  const u = new URL(base);
  u.pathname = `/${db}`;
  if (user) {
    u.username = user.name;
    u.password = user.password;
  }
  return u.toString();
};
const backupPassword = decodeURIComponent(new URL(inject("backupUrl")).password);
const appPassword = decodeURIComponent(new URL(inject("appUrl")).password);
const keys = generateBackupKeyPair();
const cronSigner = generateSigningKeyPair();
const pinnedSigners = [{ name: "cron", publicKey: cronSigner.verifyKey }];
/** What the cron gets in production: the public key with the pinned id, and its signing key. */
const signed = { signingKey: cronSigner.signingKey, pinnedKeyId: keys.keyId, pinnedSigners };
const authSecret = randomBytes(32).toString("hex");
const adminEmail = `drill-admin-${suffix}@example.test`;
let src: Pool;
let backup: Backup;
let encrypted: Uint8Array;

/** A fresh, empty Postgres for the restore: a new embedded cluster (dev Mac) or a new database on the CI server. */
async function freshTarget(): Promise<{ url: string; stop: () => Promise<void> }> {
  const roles = async (u: string) => {
    const p = new Pool({ connectionString: u, max: 1 });
    for (const r of ["gtm_app", "gtm_backup"]) {
      const exists = await p.query("SELECT 1 FROM pg_roles WHERE rolname = $1", [r]);
      if (!exists.rowCount) await p.query(`CREATE ROLE ${r} LOGIN PASSWORD '${randomBytes(12).toString("hex")}'`);
    }
    await p.end();
  };
  const db = `gtm_bk_dst_${randomBytes(4).toString("hex")}`;
  if (process.env.TEST_PG_OWNER_URL) {
    await admin.query(`CREATE DATABASE ${db}`);
    return { url: url(inject("ownerUrl"), db), stop: () => dropDatabaseWhenIdle(admin, db) };
  }
  const dir = await mkdtemp(path.join(tmpdir(), "gtm-restore-"));
  const port = await freePort();
  const pw = randomBytes(12).toString("hex");
  const pg = new EmbeddedPostgres({ databaseDir: path.join(dir, "data"), port, user: "gtm_owner", password: pw, authMethod: "scram-sha-256", persistent: false, initdbFlags: ["--encoding=UTF8"], onLog: () => {}, onError: () => {} });
  await pg.initialise();
  await pg.start();
  await pg.createDatabase(db);
  const u = `postgres://gtm_owner:${pw}@127.0.0.1:${port}/${db}`;
  await roles(u);
  return { url: u, stop: async () => (await pg.stop(), await rm(dir, { recursive: true, force: true })) };
}

async function tables(pool: Pool): Promise<Record<string, string>> {
  const c = await pool.connect();
  try {
    await c.query("BEGIN READ ONLY");
    for (const s of SESSION_SETTINGS) await c.query(s);
    const out: Record<string, string> = {};
    for (const t of await listTables(c)) out[t] = (await exportTable(c, t)).text;
    await c.query("ROLLBACK");
    return out;
  } finally {
    c.release();
  }
}

async function addUser(email: string, role: "admin" | "viewer", status: "approved" | "pending" | "disabled") {
  const { rows } = await src.query<{ id: string }>("INSERT INTO gtm.auth_user (name, email, role, status, banned) VALUES ('Drill', $1, $2, $3, $4) RETURNING id", [email, role, status, status !== "approved"]);
  await src.query("INSERT INTO gtm.auth_session (token, user_id, expires_at, updated_at) VALUES ($1, $2, now() + interval '1 day', now())", [randomBytes(16).toString("hex"), rows[0]!.id]);
  await src.query("INSERT INTO gtm.user_audit (actor_kind, action, target_user_id, target_label, detail) VALUES ('script', 'drill_seed', $1, $2, '{\"n\": 1.50, \"at\": \"x\"}'::jsonb)", [rows[0]!.id, email]);
  return rows[0]!.id;
}

beforeAll(async () => {
  await admin.query(`CREATE DATABASE ${srcDb}`);
  src = new Pool({ connectionString: url(inject("ownerUrl"), srcDb), max: 2 });
  await runMigrations(src, "test");
  const ec = JSON.parse(readFileSync(path.join(ROOT, "tests/oracle/synthetic/expected-counts.json"), "utf8")) as { seed: number; today: string };
  const c = await src.connect();
  try {
    const r = await migrateWorkbook(c, await readWorkbook(await syntheticWorkbookBuffer(generateDataset({ seed: ec.seed, today: ec.today }))), { dryRun: false, at: new Date("2027-03-15T00:00:00Z") });
    expect(r.ok).toBe(true);
    await seedGoals(c, 2027);
  } finally {
    c.release();
  }
  // App activity through the services, as gtm_app on the source database.
  const app = new Pool({ connectionString: url(inject("ownerUrl"), srcDb, { name: "gtm_app", password: appPassword }), max: 2 });
  const ctx = serviceCtx(app, "admin");
  const [a] = (await src.query<{ id: string }>("SELECT id FROM gtm.accounts ORDER BY seq LIMIT 1")).rows;
  const [p] = (await src.query<{ id: string }>("SELECT id FROM gtm.prospects ORDER BY seq LIMIT 1")).rows;
  await createEntry(ctx, { kind: "note", accountId: a!.id, body: "Drill note with ümlaut, 'quotes', \"double\", tab\tand emoji 🙂" });
  await bulkTag(ctx, "account", [a!.id], { name: `drill-${suffix}` });
  await setStatus(ctx, "prospect", p!.id, "Meeting");
  await app.end();
  // Aliases (account key and prospect email), as review "Yes" / Key phụ leave them.
  await src.query("INSERT INTO gtm.account_aliases (alias_key, account_id, reason) VALUES ($1, $2, 'drill')", [`old-drill-${suffix}.example`, a!.id]);
  await src.query("INSERT INTO gtm.prospect_aliases (kind, value, prospect_id) VALUES ('email', $1, $2)", [`old-${suffix}@drill.example`, p!.id]);
  await addUser(adminEmail, "admin", "approved");
  await addUser(`drill-admin2-${suffix}@example.test`, "admin", "approved");
  await addUser(`drill-viewer-${suffix}@example.test`, "viewer", "approved");
  await addUser(`drill-pending-${suffix}@example.test`, "viewer", "pending");
  await addUser(`drill-disabled-${suffix}@example.test`, "viewer", "disabled");
  // Failure counters are live data: backed up as 0 rows, restored empty.
  await src.query("INSERT INTO gtm.auth_failures (email_hash, scope, count) SELECT md5(g::text), 'global', 3 FROM generate_series(1, 3) g");

  const store = memoryStore();
  const r = await runDailyBackup({
    connectionString: url(inject("ownerUrl"), srcDb, { name: "gtm_backup", password: backupPassword }),
    publicKey: keys.publicKey,
    ...signed,
    store,
    vercelEnv: undefined,
    now: new Date("2027-03-16T19:05:00Z"),
  });
  expect(r).toMatchObject({ status: "written", pathname: `${BACKUP_PREFIX}gtm-2027-03-16.gtmbak` });
  encrypted = (await store.get(`${BACKUP_PREFIX}gtm-2027-03-16.gtmbak`))!;
  backup = parseBackup(decryptBackup(encrypted, keys.privateKey, pinnedSigners).plain);
}, 300_000);

afterAll(async () => {
  await src.end();
  await dropDatabaseWhenIdle(admin, srcDb);
  await admin.end();
});

const clone = (): Backup => structuredClone(backup);
/** Rewrites a table's text and its manifest entry consistently (as a bug in the writer would). */
function rewrite(b: Backup, table: string, text: string): Backup {
  b.data[table] = text;
  const e = b.manifest.tables.find((t) => t.table === table)!;
  e.rows = text === "" ? 0 : text.split("\n").length - 1;
  e.sha256 = sha256(text);
  return b;
}

describe("P-11 / AC-19 restore drill (encrypted app backup)", () => {
  it("the backup holds the plaintext only inside the ciphertext, names its key and reads as gtm_backup", () => {
    const head = Buffer.from(encrypted.subarray(0, 300)).toString("latin1");
    expect(head).toContain(keys.keyId);
    expect(Buffer.from(encrypted).toString("latin1")).not.toMatch(/example\.test|gtm\.accounts|Drill note/);
    expect(backup.manifest.source.role).toBe("gtm_backup");
    expect(backup.manifest.tables.find((t) => t.table === "gtm.auth_session")).toMatchObject({ rows: 0, excluded: true });
    expect(backup.manifest.tables.find((t) => t.table === "gtm.accounts")!.rows).toBeGreaterThan(3_000);
  });

  it("restores into a fresh database equal to the source table by table; post-rebuild, smoke and check-invariants pass", async () => {
    const target = await freshTarget();
    const pool = new Pool({ connectionString: target.url, max: 2 });
    try {
      const report = await restoreBackup(pool, backup, { environment: "test" });
      expect(report.loaded).toContain("gtm.timeline_events");
      const [before, after] = await Promise.all([tables(src), tables(pool)]);
      expect(Object.keys(after).sort()).toEqual(Object.keys(before).sort());
      const differs: string[] = [];
      for (const t of Object.keys(before)) {
        const want = (EXCLUDED_DATA as readonly string[]).includes(t.replace("gtm.", "")) ? "" : before[t];
        if (after[t] !== want) differs.push(t);
      }
      expect(differs).toEqual([]);
      for (const t of ["gtm.accounts", "gtm.prospects", "gtm.deals", "gtm.timeline_events", "gtm.account_aliases", "gtm.prospect_aliases", "gtm.merge_reviews", "gtm.user_audit", "gtm.goals", "gtm.auth_user"]) {
        expect(after[t]!.length, t).toBeGreaterThan(0);
      }
      const dvBefore = Number((await pool.query("SELECT data_version FROM gtm.app_meta")).rows[0].data_version);
      const pr = await postRebuild(pool, adminEmail, authSecret);
      expect(pr.dataVersion).toBeGreaterThan(dvBefore);
      // No session survives and the kept admin has no sign-in method until create-admin sets a fresh password (S1).
      expect((await pool.query("SELECT count(*)::int AS n FROM gtm.auth_session")).rows[0].n).toBe(0);
      expect((await pool.query("SELECT count(*)::int AS n FROM gtm.auth_account a JOIN gtm.auth_user u ON u.id = a.user_id WHERE u.email = $1", [adminEmail])).rows[0].n).toBe(0);
      const users = (await pool.query<{ email: string; status: string; banned: boolean }>("SELECT email, status, banned FROM gtm.auth_user")).rows;
      expect(users.filter((u) => u.status === "approved").map((u) => u.email)).toEqual([adminEmail]);
      expect(users.filter((u) => u.email !== adminEmail).every((u) => u.status === "disabled" && u.banned)).toBe(true);
      const sql = async (text: string, params?: unknown[]) => (await pool.query(text, params)).rows;
      const ownerRole = (await pool.query<{ u: string }>("SELECT current_user AS u")).rows[0]!.u;
      expect(failed(await dbSmoke(sql, { mode: "with-data", ownerRole }))).toEqual([]);
      const inv = await invariantReport(createDb(pool));
      expect(inv.failures).toEqual(Object.fromEntries(Object.keys(inv.failures).map((k) => [k, 0])));
      expect(inv.ok).toBe(true);
    } finally {
      await pool.end();
      await target.stop();
    }
  }, 300_000);

  it("business-only restore (operations §1.1–1.3): business tables back to the backup, access tables untouched, data_version raised", async () => {
    const target = await freshTarget();
    const pool = new Pool({ connectionString: target.url, max: 2 });
    try {
      await restoreBackup(pool, backup, { environment: "test" });
      // After the backup: a lock (access table) and damage to business data.
      await pool.query("UPDATE gtm.auth_user SET status = 'disabled', banned = true WHERE email = $1", [`drill-viewer-${suffix}@example.test`]);
      await pool.query("DELETE FROM gtm.timeline_events WHERE type = 'note'");
      await pool.query("UPDATE gtm.accounts SET notes = 'damaged' WHERE seq <= 5");
      await pool.query("UPDATE gtm.app_meta SET data_version = data_version + 50");
      const dvBefore = Number((await pool.query("SELECT data_version FROM gtm.app_meta")).rows[0].data_version);
      const r = await restoreBackup(pool, backup, { environment: "test", businessOnly: true });
      expect(r.dataVersion).toBe(dvBefore + 1);
      const now = await tables(pool);
      for (const t of ["gtm.accounts", "gtm.timeline_events", "gtm.prospects", "gtm.goals"]) expect(sha256(now[t]!), t).toBe(backup.manifest.tables.find((x) => x.table === t)!.sha256);
      expect((await pool.query("SELECT status, banned FROM gtm.auth_user WHERE email = $1", [`drill-viewer-${suffix}@example.test`])).rows[0]).toEqual({ status: "disabled", banned: true });
      // A business-only restore needs a running schema.
      const empty = await freshTarget();
      const p2 = new Pool({ connectionString: empty.url, max: 1 });
      await expect(restoreBackup(p2, clone(), { environment: "test", businessOnly: true })).rejects.toThrow(/needs the running database/);
      await p2.end();
      await empty.stop();
    } finally {
      await pool.end();
      await target.stop();
    }
  }, 300_000);

  const refused: Array<[string, (b: Backup) => Backup, RegExp]> = [
    ["a changed value", (b) => ((b.data["gtm.accounts"] = b.data["gtm.accounts"]!.replace(/"company":"([^"]*)"/, '"company":"$1X"')), b), /gtm\.accounts: sha256 differs/],
    ["a dropped row", (b) => ((b.data["gtm.prospects"] = b.data["gtm.prospects"]!.split("\n").slice(1).join("\n")), b), /gtm\.prospects: \d+ rows, manifest says/],
    ["a dropped table (data and manifest entry)", (b) => (delete b.data["gtm.deals"], (b.manifest.tables = b.manifest.tables.filter((t) => t.table !== "gtm.deals")), b), /gtm\.deals not in the backup/],
    ["a table's data missing", (b) => (delete b.data["gtm.merge_reviews"], b), /gtm\.merge_reviews: data missing/],
    ["data in an excluded table", (b) => rewrite(b, "gtm.auth_session", b.data["gtm.auth_user"]!), /excluded table carries data/],
    ["another migration", (b) => ((b.manifest.latestMigration = { hash: "0".repeat(64), createdAt: 1 }), b), /Check out the commit/],
    // The file checks pass, but the value does not survive the type round trip: the in-transaction re-export catches it.
    ["a value that changes on load", (b) => rewrite(b, "gtm.accounts", b.data["gtm.accounts"]!.replace(/"created_at":"(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}:\d{2}(?:\.\d+)?)\+00:00"/, '"created_at":"$1 $2+07:00"')), /Restored tables differ from the backup, nothing kept: gtm\.accounts/],
  ];

  it.each(refused)("refuses %s and leaves the target empty", async (_label, mutate, message) => {
    const target = await freshTarget();
    const pool = new Pool({ connectionString: target.url, max: 2 });
    try {
      await expect(restoreBackup(pool, mutate(clone()), { environment: "test" })).rejects.toThrow(message);
      const has = (await pool.query<{ ok: boolean }>("SELECT to_regclass('gtm.accounts') IS NOT NULL AS ok")).rows[0]!.ok;
      if (has) expect((await pool.query("SELECT (SELECT count(*) FROM gtm.accounts)::int + (SELECT count(*) FROM gtm.auth_user)::int AS n")).rows[0].n).toBe(0);
    } finally {
      await pool.end();
      await target.stop();
    }
  }, 120_000);

  it("refuses a target that is not empty", async () => {
    const target = await freshTarget();
    const pool = new Pool({ connectionString: target.url, max: 2 });
    try {
      await runMigrations(pool, "test");
      await pool.query("INSERT INTO gtm.campaign_tags (name) VALUES ('already here')");
      await expect(restoreBackup(pool, clone(), { environment: "test" })).rejects.toThrow(RestoreRefused);
      await expect(restoreBackup(pool, clone(), { environment: "test" })).rejects.toThrow(/not empty: gtm\.campaign_tags \(1\)/);
    } finally {
      await pool.end();
      await target.stop();
    }
  }, 120_000);

  it("a forged backup (encrypted to our key, own admin inside, signed by an unpinned key) is refused before decrypting", async () => {
    const attacker = generateSigningKeyPair();
    const forged = clone();
    forged.data["gtm.auth_user"] = forged.data["gtm.auth_user"]!.replace(/"email":"[^"]+"/, '"email":"attacker@example.test"');
    const bytes = encryptBackup(Buffer.from(JSON.stringify(forged)), { publicKey: keys.publicKey, signingKey: attacker.signingKey });
    expect(() => decryptBackup(bytes, keys.privateKey, pinnedSigners)).toThrow(/not pinned/);
    // The cron refuses to encrypt to a key other than the pinned one, and refuses when nothing is pinned.
    const other = generateBackupKeyPair();
    const conn = url(inject("ownerUrl"), srcDb, { name: "gtm_backup", password: backupPassword });
    await expect(runDailyBackup({ connectionString: conn, publicKey: other.publicKey, ...signed, store: memoryStore(), vercelEnv: undefined })).rejects.toThrow(/not the pinned backup key/);
    await expect(runDailyBackup({ connectionString: conn, publicKey: keys.publicKey, signingKey: cronSigner.signingKey, pinnedKeyId: null, store: memoryStore(), vercelEnv: undefined })).rejects.toThrow(/No backup encryption key id is pinned/);
  });

  it("C4: the restored database keeps the TARGET's environment label; every other app_meta column comes from the backup", async () => {
    const target = await freshTarget();
    const pool = new Pool({ connectionString: target.url, max: 2 });
    try {
      await restoreBackup(pool, backup, { environment: "local" });
      const [meta] = (await pool.query("SELECT environment, data_version FROM gtm.app_meta")).rows;
      expect(meta.environment).toBe("local");
      expect(JSON.parse(backup.data["gtm.app_meta"]!.split("\n")[0]!)).toMatchObject({ environment: "test", data_version: Number(meta.data_version) });
    } finally {
      await pool.end();
      await target.stop();
    }
  }, 120_000);

  it("C5: a schema with a sequence, identity or generated column in gtm is refused (the JSON load cannot fill them)", async () => {
    const target = await freshTarget();
    const pool = new Pool({ connectionString: target.url, max: 2 });
    try {
      await runMigrations(pool, "test");
      await pool.query("CREATE SEQUENCE gtm.pp_seq");
      await expect(restoreBackup(pool, clone(), { environment: "test" })).rejects.toThrow(/sequence, identity or generated column .*pp_seq/);
      await pool.query("DROP SEQUENCE gtm.pp_seq");
      await pool.query("ALTER TABLE gtm.campaign_tags ADD COLUMN pp_gen int GENERATED ALWAYS AS (1) STORED");
      await expect(restoreBackup(pool, clone(), { environment: "test" })).rejects.toThrow(/campaign_tags\.pp_gen/);
    } finally {
      await pool.end();
      await target.stop();
    }
  }, 120_000);

  it("C3: JSON null in a jsonb column is refused at backup time by name; the record digest tells it from SQL NULL", async () => {
    const db = `gtm_bk_jnull_${randomBytes(3).toString("hex")}`;
    await admin.query(`CREATE DATABASE ${db}`);
    const pool = new Pool({ connectionString: url(inject("ownerUrl"), db), max: 1 });
    try {
      await runMigrations(pool, "test");
      await pool.query("INSERT INTO gtm.import_batches (status, file_name, rows_read, created_at, preview_summary) VALUES ('expired', 'j.csv', 0, now(), 'null'::jsonb)");
      const c = await pool.connect();
      try {
        await expect(backupDatabase(c)).rejects.toThrow(/gtm\.import_batches\.preview_summary holds 1 JSON null/);
        await c.query("UPDATE gtm.import_batches SET preview_summary = NULL");
        const ok = (await backupDatabase(c))!;
        const e = ok.manifest.tables.find((t) => t.table === "gtm.import_batches")!;
        // The same row with JSON null would have the same NDJSON but another record digest.
        await c.query("UPDATE gtm.import_batches SET preview_summary = 'null'::jsonb");
        await c.query("BEGIN READ ONLY");
        for (const q of SESSION_SETTINGS) await c.query(q);
        const now = await exportTable(c, "gtm.import_batches");
        await c.query("ROLLBACK");
        expect(now.sha256).toBe(e.sha256);
        expect(now.recordSha256).not.toBe(e.recordSha256);
      } finally {
        c.release();
      }
    } finally {
      await pool.end();
      await dropDatabaseWhenIdle(admin, db);
    }
  }, 120_000);

  it("the daily backup refuses any role but gtm_backup, never overwrites a day, and keeps retention to backup names", async () => {
    const store = memoryStore();
    await expect(runDailyBackup({ connectionString: url(inject("ownerUrl"), srcDb), publicKey: keys.publicKey, ...signed, store, vercelEnv: undefined })).rejects.toThrow(/gtm_backup/);
    await store.put("gtm-backups/notes.txt", new Uint8Array([1]));
    // 90 earlier daily files (Nov–Jan): retention keeps 14 daily + the newest of 8 ISO weeks.
    for (let i = 1; i <= 90; i++) await store.put(`${BACKUP_PREFIX}gtm-${new Date(Date.UTC(2027, 1, 1) - i * 86_400_000).toISOString().slice(0, 10)}.gtmbak`, new Uint8Array([i]));
    const r = await runDailyBackup({ connectionString: url(inject("ownerUrl"), srcDb, { name: "gtm_backup", password: backupPassword }), publicKey: keys.publicKey, ...signed, store, vercelEnv: undefined, now: new Date("2027-02-01T19:00:00Z") });
    expect(r.status).toBe("written");
    const again = await runDailyBackup({ connectionString: url(inject("ownerUrl"), srcDb, { name: "gtm_backup", password: backupPassword }), publicKey: keys.publicKey, ...signed, store, vercelEnv: undefined, now: new Date("2027-02-01T21:00:00Z") });
    expect(again.status).toBe("exists");
    const left = [...store.files.keys()].sort();
    expect(left).toContain("gtm-backups/notes.txt");
    const kept = left.filter((p) => p.endsWith(".gtmbak"));
    expect(kept.length).toBeGreaterThanOrEqual(14);
    expect(kept.length).toBeLessThanOrEqual(14 + 8);
    expect(kept).not.toContain(`${BACKUP_PREFIX}gtm-2026-11-03.gtmbak`);
    expect(left).toContain(`${BACKUP_PREFIX}gtm-2027-02-01.gtmbak`);
    expect(await runDailyBackup({ connectionString: undefined, publicKey: undefined, signingKey: undefined, store, vercelEnv: undefined })).toEqual({ status: "not_configured" });
    await expect(runDailyBackup({ connectionString: undefined, publicKey: keys.publicKey, ...signed, store, vercelEnv: "production" })).rejects.toThrow(/not configured/);
  }, 120_000);

  it("a file already under today's name must verify (pinned signer, pinned key, signed that day); otherwise the run fails and deletes nothing", async () => {
    // The Mac key is pinned (restore accepts it), but the store only ever holds cron-signed files.
    const macSigner = generateSigningKeyPair();
    const as = { connectionString: url(inject("ownerUrl"), srcDb, { name: "gtm_backup", password: backupPassword }), publicKey: keys.publicKey, ...signed, pinnedSigners: [...pinnedSigners, { name: "mac", publicKey: macSigner.verifyKey }], vercelEnv: undefined, now: new Date("2027-03-10T19:00:00Z") };
    const today = `${BACKUP_PREFIX}gtm-2027-03-10.gtmbak`;
    const old = `${BACKUP_PREFIX}gtm-2026-01-01.gtmbak`;
    const plain = new TextEncoder().encode("{}");
    const planted: Array<[string, Uint8Array, RegExp]> = [
      ["garbage", new Uint8Array([1, 2, 3]), /does not verify/],
      ["an unpinned signer", encryptBackup(plain, { publicKey: keys.publicKey, signingKey: generateSigningKeyPair().signingKey }, as.now), /does not verify.*unknown signer/],
      ["an old genuine file renamed", encryptBackup(plain, { publicKey: keys.publicKey, signingKey: cronSigner.signingKey }, new Date("2027-01-02T19:00:00Z")), /signed on 2027-01-02 \(rollback\)/],
      ["a genuine file signed by the Mac key", encryptBackup(plain, { publicKey: keys.publicKey, signingKey: macSigner.signingKey }, as.now), /does not verify.*unknown signer/],
      ["another encryption key", encryptBackup(plain, { publicKey: generateBackupKeyPair().publicKey, signingKey: cronSigner.signingKey }, as.now), /another key/],
    ];
    for (const [what, bytes, why] of planted) {
      const store = memoryStore();
      await store.put(old, new Uint8Array([9]));
      await store.put(today, bytes);
      await expect(runDailyBackup({ ...as, store }), what).rejects.toThrow(why);
      expect([...store.files.keys()].sort(), what).toEqual([old, today]);
    }
    // A genuine file for today: "exists", as before.
    const store = memoryStore();
    expect((await runDailyBackup({ ...as, store })).status).toBe("written");
    expect(await runDailyBackup({ ...as, store, now: new Date("2027-03-10T22:00:00Z") })).toMatchObject({ status: "exists", pathname: today });
  }, 120_000);
});
