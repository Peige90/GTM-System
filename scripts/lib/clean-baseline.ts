// The baseline of check:db --pre-pii (build plan §3.4): a throwaway Postgres
// on this Mac (embedded-postgres, the same build the tests use), set up like
// production — roles gtm_app and gtm_backup created by SQL with LOGIN only,
// then every migration of this checkout applied by the owner — and its catalog
// fingerprint read. The cluster and its temp directory are removed afterwards.
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import EmbeddedPostgres from "embedded-postgres";
import { Pool } from "pg";
import { freePort, prepareDatabase } from "../../tests/support/test-db";
import type { Sql } from "./db-checks";
import { type Fingerprint, fingerprint } from "./pre-pii";

/** Fingerprint of `ownerUrl`'s database through a READ ONLY transaction (rolled back). */
export async function readFingerprint(ownerUrl: string, opts: { ignoreRoles?: readonly string[] } = {}): Promise<Fingerprint> {
  const pool = new Pool({ connectionString: ownerUrl, max: 1 });
  const client = await pool.connect();
  try {
    await client.query("BEGIN TRANSACTION READ ONLY");
    const sql: Sql = async (text, params) => (await client.query(text, params)).rows;
    return await fingerprint(sql, opts);
  } finally {
    await client.query("ROLLBACK").catch(() => {});
    client.release();
    await pool.end();
  }
}

/**
 * A new, empty embedded cluster (temp dir) with roles gtm_app and gtm_backup created by SQL with LOGIN only, as in
 * production; no migration applied. `stop()` removes it. Used by `pnpm restore --scratch` (restore test, AC-19).
 */
export async function scratchCluster(): Promise<{ ownerUrl: string; stop: () => Promise<void> }> {
  const dir = await mkdtemp(path.join(tmpdir(), "gtm-scratch-"));
  const port = await freePort();
  const pw = randomBytes(18).toString("hex");
  const pg = new EmbeddedPostgres({ databaseDir: path.join(dir, "data"), port, user: "gtm_owner", password: pw, authMethod: "scram-sha-256", persistent: false, initdbFlags: ["--encoding=UTF8"], onLog: () => {}, onError: () => {} });
  const stop = async () => {
    await pg.stop().catch(() => {});
    await rm(dir, { recursive: true, force: true });
  };
  try {
    await pg.initialise();
    await pg.start();
    await pg.createDatabase("gtm_restore");
    const ownerUrl = `postgres://gtm_owner:${pw}@127.0.0.1:${port}/gtm_restore`;
    const pool = new Pool({ connectionString: ownerUrl, max: 1 });
    try {
      for (const r of ["gtm_app", "gtm_backup"]) await pool.query(`CREATE ROLE ${r} LOGIN PASSWORD '${randomBytes(18).toString("hex")}'`);
      await pool.query("REVOKE CREATE ON SCHEMA public FROM PUBLIC");
    } finally {
      await pool.end();
    }
    return { ownerUrl, stop };
  } catch (err) {
    await stop();
    throw err;
  }
}

/** A freshly migrated database in a new embedded cluster: its fingerprint is what a clean database looks like. */
export async function cleanBaseline(): Promise<Fingerprint> {
  const dir = await mkdtemp(path.join(tmpdir(), "gtm-baseline-"));
  const port = await freePort();
  const pw = randomBytes(18).toString("hex");
  const pg = new EmbeddedPostgres({
    databaseDir: path.join(dir, "data"),
    port,
    user: "gtm_owner",
    password: pw,
    authMethod: "scram-sha-256",
    persistent: false,
    initdbFlags: ["--encoding=UTF8"],
    onLog: () => {},
    onError: () => {},
  });
  try {
    await pg.initialise();
    await pg.start();
    await pg.createDatabase("gtm_baseline");
    const ownerUrl = `postgres://gtm_owner:${pw}@127.0.0.1:${port}/gtm_baseline`;
    await prepareDatabase(ownerUrl, randomBytes(18).toString("hex"), randomBytes(18).toString("hex"));
    return await readFingerprint(ownerUrl);
  } finally {
    await pg.stop().catch(() => {});
    await rm(dir, { recursive: true, force: true });
  }
}
