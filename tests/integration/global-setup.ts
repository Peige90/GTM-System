// Throwaway Postgres for integration tests (no Docker on this machine):
// embedded-postgres in a temp dir, roles gtm_app / gtm_backup created like
// U7 in production, migrations applied by the owner, environment = 'test'.
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import EmbeddedPostgres from "embedded-postgres";
import { Pool } from "pg";
import type { TestProject } from "vitest/node";
import { runMigrations } from "../../scripts/lib/migrate";

declare module "vitest" {
  export interface ProvidedContext {
    ownerUrl: string;
    appUrl: string;
    backupUrl: string;
  }
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      srv.close(() => (addr && typeof addr === "object" ? resolve(addr.port) : reject(new Error("no port"))));
    });
  });
}

const secret = () => randomBytes(18).toString("hex");

/** Roles exactly like U7 in production: created by SQL, LOGIN, no other attributes. */
async function prepare(ownerUrl: string, appPassword: string, backupPassword: string) {
  const owner = new Pool({ connectionString: ownerUrl, max: 1 });
  try {
    for (const [role, pw] of [["gtm_app", appPassword], ["gtm_backup", backupPassword]] as const) {
      const exists = await owner.query("SELECT 1 FROM pg_roles WHERE rolname = $1", [role]);
      const verb = exists.rowCount ? "ALTER" : "CREATE";
      await owner.query(`${verb} ROLE ${role} LOGIN PASSWORD '${pw.replace(/'/g, "''")}'`);
    }
    // Like a managed Postgres: ordinary roles may connect but not create in public.
    await owner.query("REVOKE CREATE ON SCHEMA public FROM PUBLIC");
    await runMigrations(owner, "test");
  } finally {
    await owner.end();
  }
}

/**
 * CI mode (plan M0.7): an external Postgres whose app and backup connections go
 * through PgBouncer in transaction mode, so session-only features fail here.
 *   TEST_PG_OWNER_URL     direct owner connection (postgres://owner:pw@host:5432/db)
 *   TEST_PG_POOLER_URL    pooler address without credentials (postgres://host:6432/db)
 *   TEST_PG_APP_PASSWORD / TEST_PG_BACKUP_PASSWORD   generated per CI run
 */
async function external(project: TestProject) {
  const ownerUrl = process.env.TEST_PG_OWNER_URL!;
  const pooler = new URL(process.env.TEST_PG_POOLER_URL ?? "");
  const appPassword = process.env.TEST_PG_APP_PASSWORD;
  const backupPassword = process.env.TEST_PG_BACKUP_PASSWORD;
  if (!pooler.host || !appPassword || !backupPassword) {
    throw new Error("TEST_PG_OWNER_URL needs TEST_PG_POOLER_URL, TEST_PG_APP_PASSWORD and TEST_PG_BACKUP_PASSWORD");
  }
  await prepare(ownerUrl, appPassword, backupPassword);
  const via = (user: string, pass: string) => {
    const u = new URL(pooler.toString());
    u.username = user;
    u.password = pass;
    return u.toString();
  };
  project.provide("ownerUrl", ownerUrl);
  project.provide("appUrl", via("gtm_app", appPassword));
  project.provide("backupUrl", via("gtm_backup", backupPassword));
  return async () => {};
}

export default async function setup(project: TestProject) {
  if (process.env.TEST_PG_OWNER_URL) return external(project);

  const dir = await mkdtemp(path.join(tmpdir(), "gtm-pg-"));
  const port = await freePort();
  const ownerPassword = secret();
  const pg = new EmbeddedPostgres({
    databaseDir: path.join(dir, "data"),
    port,
    user: "gtm_owner",
    password: ownerPassword,
    authMethod: "scram-sha-256",
    persistent: false,
    onLog: () => {},
    onError: (e) => console.error("[embedded-postgres]", e),
  });
  await pg.initialise();
  await pg.start();
  await pg.createDatabase("gtm_test");

  const url = (user: string, pass: string) => `postgres://${user}:${pass}@127.0.0.1:${port}/gtm_test`;
  const ownerUrl = url("gtm_owner", ownerPassword);
  const appPassword = secret();
  const backupPassword = secret();
  await prepare(ownerUrl, appPassword, backupPassword);

  project.provide("ownerUrl", ownerUrl);
  project.provide("appUrl", url("gtm_app", appPassword));
  project.provide("backupUrl", url("gtm_backup", backupPassword));

  return async () => {
    await pg.stop();
    await rm(dir, { recursive: true, force: true });
  };
}
