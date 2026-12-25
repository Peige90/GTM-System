// Throwaway test database shared by the integration global setup and the e2e
// runner. Roles gtm_app / gtm_backup are created like U7 in production (SQL,
// LOGIN, nothing else), migrations are applied by the owner, environment = 'test'.
//   Local: embedded-postgres in a temp dir (no Docker on the dev Mac).
//   CI:    an external Postgres (TEST_PG_OWNER_URL); app/backup connections go
//          through PgBouncer when TEST_PG_POOLER_URL is set and `viaPooler` is asked.
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import EmbeddedPostgres from "embedded-postgres";
import { Pool } from "pg";
import { runMigrations } from "../../scripts/lib/migrate";

// embedded-postgres registers async-exit-hook at import time, on `beforeExit`,
// `exit` and signals. The `beforeExit` handler calls process.exit(0), which
// overwrote the exit code vitest and the e2e runner set: failing integration and
// e2e runs exited 0, locally and in CI, until 25/12. Its `exit` handler then calls
// embedded-postgres' shutdown without the callback it needs and throws. Remove
// both; the test database is stopped by our own teardown (`stop()`), and the
// SIGINT/SIGTERM cleanup (Ctrl-C) stays in place.
export function isAsyncExitHookListener(fn: (...args: unknown[]) => unknown): boolean {
  const src = Function.prototype.toString.call(fn);
  return src.includes("eventFilters") && src.includes("exit(");
}
const emitter = process as unknown as NodeJS.EventEmitter;
for (const event of ["beforeExit", "exit"]) {
  for (const l of emitter.listeners(event) as ((...args: unknown[]) => unknown)[]) {
    if (isAsyncExitHookListener(l)) emitter.removeListener(event, l);
  }
}

export type TestDatabase = { ownerUrl: string; appUrl: string; backupUrl: string; stop: () => Promise<void> };

export function freePort(): Promise<number> {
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
export async function prepareDatabase(ownerUrl: string, appPassword: string, backupPassword: string): Promise<void> {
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

/** External Postgres (CI). Passwords come from the CI job, generated per run. */
async function external(viaPooler: boolean): Promise<TestDatabase> {
  const ownerUrl = process.env.TEST_PG_OWNER_URL!;
  const appPassword = process.env.TEST_PG_APP_PASSWORD;
  const backupPassword = process.env.TEST_PG_BACKUP_PASSWORD;
  if (!appPassword || !backupPassword) throw new Error("TEST_PG_OWNER_URL needs TEST_PG_APP_PASSWORD and TEST_PG_BACKUP_PASSWORD");
  let base = new URL(ownerUrl);
  if (viaPooler) {
    base = new URL(process.env.TEST_PG_POOLER_URL ?? "");
    if (!base.host) throw new Error("TEST_PG_POOLER_URL is required for pooled connections");
  }
  await prepareDatabase(ownerUrl, appPassword, backupPassword);
  const via = (user: string, pass: string) => {
    const u = new URL(base.toString());
    u.username = user;
    u.password = pass;
    return u.toString();
  };
  return { ownerUrl, appUrl: via("gtm_app", appPassword), backupUrl: via("gtm_backup", backupPassword), stop: async () => {} };
}

export async function startTestDatabase(opts: { viaPooler: boolean }): Promise<TestDatabase> {
  if (process.env.TEST_PG_OWNER_URL) return external(opts.viaPooler);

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
    // Like Neon and the CI image: UTF-8. Without it initdb picks SQL_ASCII and string
    // functions (btrim, left, ILIKE) work on bytes, not characters.
    initdbFlags: ["--encoding=UTF8"],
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
  await prepareDatabase(ownerUrl, appPassword, backupPassword);
  return {
    ownerUrl,
    appUrl: url("gtm_app", appPassword),
    backupUrl: url("gtm_backup", backupPassword),
    stop: async () => {
      await pg.stop();
      await rm(dir, { recursive: true, force: true });
    },
  };
}
