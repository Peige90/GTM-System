// S-3: check-db (P-6 catalog) passes on the migrated test database and fails
// for the right reason in each broken state. Every case restores the database.
import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";
import { Pool } from "pg";
import { afterAll, describe, expect, inject, it } from "vitest";
import { type Sql, catalogChecks, failed, roleChecks } from "../../scripts/lib/db-checks";

const owner = new Pool({ connectionString: inject("ownerUrl"), max: 1 });
afterAll(() => owner.end());

const sql: Sql = async (text, params) => (await owner.query(text, params)).rows;
const ownerRole = async () => (await owner.query<{ u: string }>("SELECT current_user AS u")).rows[0]!.u;

async function failures() {
  return failed(await catalogChecks(sql, { ownerRole: await ownerRole(), expectEnvironment: "test" }));
}

/**
 * Break the database, expect exactly one failing check matching `name`/`detail`
 * (or, with exact = false, at least that one among others), then repair.
 */
async function expectFailure(breakSql: string[], repairSql: string[], name: RegExp, detail: RegExp, exact = true) {
  try {
    for (const s of breakSql) await owner.query(s);
    const bad = await failures();
    const hit = bad.filter((b) => name.test(b.name) && detail.test(b.detail ?? ""));
    expect(hit).toHaveLength(1);
    if (exact) expect(bad).toEqual(hit);
  } finally {
    for (const s of repairSql) await owner.query(s).catch(() => {});
  }
  expect(await failures()).toEqual([]);
}

describe("check-db catalog (P-6, S-3)", () => {
  it("passes on the migrated database", async () => {
    const results = await catalogChecks(sql, { ownerRole: await ownerRole(), expectEnvironment: "test" });
    expect(failed(results)).toEqual([]);
    expect(results.length).toBeGreaterThanOrEqual(12);
  });

  it("fails on the wrong environment label", async () => {
    const bad = failed(await catalogChecks(sql, { ownerRole: await ownerRole(), expectEnvironment: "production" }));
    expect(bad).toEqual([{ name: "app_meta.environment = production", ok: false, detail: "is test" }]);
  });

  it("fails when a role has SUPERUSER (a superuser also holds every write privilege)", async () => {
    await expectFailure(["ALTER ROLE gtm_backup SUPERUSER"], ["ALTER ROLE gtm_backup NOSUPERUSER"], /gtm_backup: no elevated/, /SUPERUSER/, false);
  });

  it.each([
    ["CREATEROLE", "ALTER ROLE gtm_app CREATEROLE", "ALTER ROLE gtm_app NOCREATEROLE"],
    ["CREATEDB", "ALTER ROLE gtm_app CREATEDB", "ALTER ROLE gtm_app NOCREATEDB"],
  ])("fails when a role has %s", async (attr, breakIt, repair) => {
    await expectFailure([breakIt], [repair], /no elevated attribute/, new RegExp(attr));
  });

  it("fails when a role is a member of neon_superuser", async () => {
    await expectFailure(
      ["CREATE ROLE neon_superuser NOLOGIN", "GRANT neon_superuser TO gtm_app"],
      ["REVOKE neon_superuser FROM gtm_app", "DROP ROLE neon_superuser"],
      /gtm_app: no elevated/,
      /member of neon_superuser/,
    );
  });

  it("fails when PUBLIC has a privilege on schema gtm", async () => {
    await expectFailure(["GRANT USAGE ON SCHEMA gtm TO PUBLIC"], ["REVOKE USAGE ON SCHEMA gtm FROM PUBLIC"], /schema gtm: no privilege/, /PUBLIC has USAGE/);
  });

  it("fails when a stranger role has a privilege on a gtm sequence", async () => {
    await expectFailure(
      ["CREATE ROLE gtm_t_stranger NOLOGIN", "CREATE SEQUENCE gtm.s3_probe_seq", "GRANT USAGE ON SEQUENCE gtm.s3_probe_seq TO gtm_t_stranger"],
      ["DROP SEQUENCE gtm.s3_probe_seq", "DROP ROLE gtm_t_stranger"],
      /tables and sequences/,
      /gtm_t_stranger on gtm\.s3_probe_seq/,
    );
  });

  it("fails when a stranger role has a privilege on a gtm table", async () => {
    await expectFailure(
      ["CREATE ROLE gtm_t_stranger2 NOLOGIN", "GRANT SELECT ON gtm.auth_user TO gtm_t_stranger2"],
      ["REVOKE ALL ON gtm.auth_user FROM gtm_t_stranger2", "DROP ROLE gtm_t_stranger2"],
      /tables and sequences/,
      /gtm_t_stranger2 on gtm\.auth_user/,
    );
  });

  it("fails when an app table sits in public", async () => {
    await expectFailure(["CREATE TABLE public.s3_leak (id int)"], ["DROP TABLE public.s3_leak"], /no table in schema public/, /public\.s3_leak/);
  });

  it("fails when the role authenticated exists", async () => {
    await expectFailure(["CREATE ROLE authenticated NOLOGIN"], ["DROP ROLE authenticated"], /authenticated\/anonymous/, /authenticated/);
  });

  it.each(["INSERT", "UPDATE", "DELETE", "TRUNCATE"])("fails when gtm_backup has %s", async (priv) => {
    await expectFailure(
      [`GRANT ${priv} ON gtm.user_audit TO gtm_backup`],
      [`REVOKE ${priv} ON gtm.user_audit FROM gtm_backup`],
      /gtm_backup: no INSERT/,
      new RegExp(`${priv} on gtm\\.user_audit`),
    );
  });

  it("fails when gtm_backup cannot read drizzle", async () => {
    await expectFailure(
      ["REVOKE SELECT ON drizzle.__drizzle_migrations FROM gtm_backup"],
      ["GRANT SELECT ON drizzle.__drizzle_migrations TO gtm_backup"],
      /gtm_backup reads every/,
      /drizzle\.__drizzle_migrations/,
    );
  });

  it("fails when gtm_app owns a table", async () => {
    await expectFailure(
      ["CREATE TABLE gtm.s3_owned (id int)", "ALTER TABLE gtm.s3_owned OWNER TO gtm_app"],
      ["DROP TABLE gtm.s3_owned"],
      /gtm_app: no elevated/,
      /owns 1 relation/,
    );
  });

  it("fails when gtm_app has CREATE on gtm", async () => {
    await expectFailure(["GRANT CREATE ON SCHEMA gtm TO gtm_app"], ["REVOKE CREATE ON SCHEMA gtm FROM gtm_app"], /gtm_app: no elevated/, /CREATE on schema gtm/);
  });

  it("fails when gtm_app may UPDATE user_audit", async () => {
    await expectFailure(
      ["GRANT UPDATE ON gtm.user_audit TO gtm_app"],
      ["REVOKE UPDATE ON gtm.user_audit FROM gtm_app"],
      /user_audit/,
      /UPDATE/,
    );
  });

  it.each(["campaign_audit", "goal_audit"])("fails when gtm_app may DELETE %s", async (table) => {
    await expectFailure([`GRANT DELETE ON gtm.${table} TO gtm_app`], [`REVOKE DELETE ON gtm.${table} FROM gtm_app`], new RegExp(table), /DELETE/);
  });

  it.each([
    ["accounts", "accounts_account_key_key", "account_key"],
    ["prospects", "prospects_prospect_key_key", "prospect_key"],
  ])("fails when the %s key is not deferrable", async (table, constraint, column) => {
    // Postgres can only ALTER CONSTRAINT foreign keys: drop and re-add instead.
    const replace = (mode: string) => [
      `ALTER TABLE gtm.${table} DROP CONSTRAINT ${constraint}`,
      `ALTER TABLE gtm.${table} ADD CONSTRAINT ${constraint} UNIQUE (${column}) ${mode}`,
    ];
    const repair = replace("DEFERRABLE INITIALLY DEFERRED");
    await expectFailure(replace("NOT DEFERRABLE"), repair, new RegExp(`${column}: UNIQUE DEFERRABLE`), /not DEFERRABLE/);
    await expectFailure(replace("DEFERRABLE INITIALLY IMMEDIATE"), repair, new RegExp(`${column}: UNIQUE DEFERRABLE`), /not INITIALLY DEFERRED/);
    await expectFailure([`ALTER TABLE gtm.${table} DROP CONSTRAINT ${constraint}`], repair, new RegExp(`${column}: UNIQUE DEFERRABLE`), /missing/);
  });

  it("fails when a gate schema is left over", async () => {
    await expectFailure(["CREATE SCHEMA gtm_gate"], ["DROP SCHEMA gtm_gate"], /gate M0\.11/, /gtm_gate/);
  });

  it("fails when PUBLIC may execute a gtm function", async () => {
    await expectFailure(
      ["CREATE FUNCTION gtm.s3_fn() RETURNS int LANGUAGE sql AS 'SELECT 1'", "GRANT EXECUTE ON FUNCTION gtm.s3_fn() TO PUBLIC"],
      ["DROP FUNCTION gtm.s3_fn()"],
      /PUBLIC cannot EXECUTE/,
      /s3_fn/,
    );
  });

  it("--roles-only checks pass and catch a missing role", async () => {
    expect(failed(await roleChecks(sql))).toEqual([]);
    try {
      await owner.query("ALTER ROLE gtm_backup RENAME TO gtm_backup_s3_tmp");
      const bad = failed(await roleChecks(sql));
      expect(bad.map((b) => b.detail)).toEqual(["gtm_backup missing (pnpm setup:roles)"]);
    } finally {
      await owner.query("ALTER ROLE gtm_backup_s3_tmp RENAME TO gtm_backup");
    }
  });

  it("the check:db command passes against this database (as CI runs it)", async () => {
    const repo = path.resolve(import.meta.dirname, "../..");
    const { stdout } = await promisify(execFile)(process.execPath, ["--import", "tsx", "scripts/check-db.ts"], {
      cwd: repo,
      env: { NODE_ENV: "test", PATH: process.env.PATH, HOME: process.env.HOME, GTM_LOCAL_DATABASE_URL: inject("ownerUrl") },
    });
    expect(stdout).toMatch(/check-db PASSED/);
    expect(stdout).not.toMatch(/FAIL /);
  });
});
