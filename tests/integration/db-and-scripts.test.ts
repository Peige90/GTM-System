// M0.8 database privileges and the create-admin script core.
import { Pool } from "pg";
import { afterAll, describe, expect, inject, it } from "vitest";
import { createAdmin } from "../../scripts/lib/create-admin-core";
import { hashEmail } from "@/server/auth/policy";
import { harness, signIn, strongPassword, uniqueEmail, userRow } from "./helpers";

const h = harness();
const backup = new Pool({ connectionString: inject("backupUrl"), max: 1 });
afterAll(async () => {
  await backup.end();
  await h.close();
});

describe("grants (M0.8)", () => {
  it("app_meta has one row marked test", async () => {
    const { rows } = await h.appPool.query("SELECT id, data_version, environment FROM gtm.app_meta");
    expect(rows).toEqual([{ id: 1, data_version: "0", environment: "test" }]);
  });

  it("gtm_app can read and write rows", async () => {
    const key = `grant-test-${Date.now()}`;
    await h.appPool.query("INSERT INTO gtm.auth_rate_limit (key, count, last_request) VALUES ($1, 1, 0)", [key]);
    await h.appPool.query("UPDATE gtm.auth_rate_limit SET count = 2 WHERE key = $1", [key]);
    const del = await h.appPool.query("DELETE FROM gtm.auth_rate_limit WHERE key = $1", [key]);
    expect(del.rowCount).toBe(1);
  });

  it("user_audit is append-only for gtm_app", async () => {
    const ins = await h.appPool.query(
      "INSERT INTO gtm.user_audit (actor_kind, action) VALUES ('system', 'grant_test') RETURNING id",
    );
    const id = ins.rows[0].id;
    expect((await h.appPool.query("SELECT 1 FROM gtm.user_audit WHERE id = $1", [id])).rowCount).toBe(1);
    await expect(h.appPool.query("UPDATE gtm.user_audit SET target_label = 'x' WHERE id = $1", [id])).rejects.toThrow(
      /permission denied/,
    );
    await expect(h.appPool.query("DELETE FROM gtm.user_audit WHERE id = $1", [id])).rejects.toThrow(/permission denied/);
    await expect(h.appPool.query("TRUNCATE gtm.user_audit")).rejects.toThrow(/permission denied/);
  });

  it("gtm_app cannot create, alter or drop objects", async () => {
    await expect(h.appPool.query("CREATE TABLE gtm.evil (id int)")).rejects.toThrow(/permission denied/);
    await expect(h.appPool.query("CREATE TABLE public.evil (id int)")).rejects.toThrow(/permission denied/);
    await expect(h.appPool.query("DROP TABLE gtm.user_audit")).rejects.toThrow(/must be owner/);
    await expect(h.appPool.query("ALTER TABLE gtm.auth_user ADD COLUMN x int")).rejects.toThrow(/must be owner/);
    const { rows } = await h.appPool.query("SELECT has_schema_privilege('gtm_app', 'gtm', 'CREATE') AS c");
    expect(rows[0].c).toBe(false);
  });

  it("gtm_backup can only read gtm and drizzle", async () => {
    const meta = await backup.query("SELECT environment FROM gtm.app_meta");
    expect(meta.rows[0].environment).toBe("test");
    const migrations = await backup.query("SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations");
    expect(migrations.rows[0].n).toBeGreaterThan(0);
    await expect(backup.query("INSERT INTO gtm.user_audit (actor_kind, action) VALUES ('system', 'x')")).rejects.toThrow(
      /permission denied/,
    );
    await expect(backup.query("DELETE FROM gtm.auth_session")).rejects.toThrow(/permission denied/);
  });

  it("functions the owner creates later are not executable by PUBLIC", async () => {
    await h.ownerPool.query("CREATE FUNCTION gtm.grant_probe() RETURNS int LANGUAGE sql AS 'SELECT 1'");
    try {
      const { rows } = await h.ownerPool.query(
        "SELECT has_function_privilege('gtm_app', 'gtm.grant_probe()', 'EXECUTE') AS app, has_function_privilege('public', 'gtm.grant_probe()', 'EXECUTE') AS pub",
      );
      expect(rows[0]).toEqual({ app: false, pub: false });
    } finally {
      await h.ownerPool.query("DROP FUNCTION gtm.grant_probe()");
    }
  });

  it("no role other than the owner, gtm_app and gtm_backup has privileges on gtm", async () => {
    const { rows } = await h.ownerPool.query(`
      SELECT DISTINCT grantee FROM information_schema.role_table_grants WHERE table_schema = 'gtm'
      UNION
      SELECT r.rolname FROM pg_namespace n, aclexplode(n.nspacl) a JOIN pg_roles r ON r.oid = a.grantee
      WHERE n.nspname = 'gtm'`);
    const owner = (await h.ownerPool.query("SELECT current_user AS u")).rows[0].u;
    expect(rows.map((r) => r.grantee ?? r.rolname).sort()).toEqual([owner, "gtm_app", "gtm_backup"].sort());
  });
});

describe("create-admin", () => {
  it("creates an approved admin with a working password, audit row and cleared failures", async () => {
    const email = uniqueEmail("Admin").toUpperCase();
    const password = strongPassword();
    const normalized = email.toLowerCase();
    await h.ownerPool.query("INSERT INTO gtm.auth_failures (email_hash, count, locked_until) VALUES ($1, 9, now() + interval '1 hour')", [
      hashEmail(normalized, h.secret),
    ]);

    const { userId } = await createAdmin(h.ownerPool, { email, name: "First Admin", password }, h.secret);

    expect(await userRow(h, normalized)).toMatchObject({
      id: userId,
      role: "admin",
      status: "approved",
      banned: false,
      must_change_password: false,
    });
    const audit = await h.ownerPool.query("SELECT actor_kind, actor_user_id, action, detail FROM gtm.user_audit WHERE target_user_id = $1", [
      userId,
    ]);
    expect(audit.rows).toEqual([
      { actor_kind: "script", actor_user_id: null, action: "create_admin", detail: { script: "create-admin" } },
    ]);
    expect(JSON.stringify(audit.rows)).not.toContain(password);
    const failures = await h.ownerPool.query("SELECT 1 FROM gtm.auth_failures WHERE email_hash = $1", [hashEmail(normalized, h.secret)]);
    expect(failures.rowCount).toBe(0);

    const login = await signIn(h, normalized, password);
    expect(login.status).toBe(200);
  });

  it("refuses a duplicate email and a short password without writing anything", async () => {
    const email = uniqueEmail("dup");
    await createAdmin(h.ownerPool, { email, name: "A", password: strongPassword() }, h.secret);
    await expect(createAdmin(h.ownerPool, { email, name: "B", password: strongPassword() }, h.secret)).rejects.toThrow(
      /already exists/,
    );
    const short = uniqueEmail("short");
    await expect(createAdmin(h.ownerPool, { email: short, name: "C", password: "too-short" }, h.secret)).rejects.toThrow(
      /12/,
    );
    await expect(createAdmin(h.ownerPool, { email: short, name: "C", password: strongPassword() }, "")).rejects.toThrow(
      /BETTER_AUTH_SECRET/,
    );
    expect(await userRow(h, short)).toBeUndefined();
  });
});
