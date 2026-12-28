// M0.8 database privileges and the create-admin script core.
import { randomBytes } from "node:crypto";
import { Pool } from "pg";
import { afterAll, describe, expect, inject, it } from "vitest";
import { createAdmin, createGoogleOnlyAdmin } from "../../scripts/lib/create-admin-core";
import { type Sql, catalogChecks } from "../../scripts/lib/db-checks";
import { buildPoolConfig } from "@/server/db/pool-config";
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
    // data_version starts at 0 and only grows; other files' business writes raise it (any file order).
    expect(rows).toEqual([{ id: 1, data_version: expect.stringMatching(/^\d+$/), environment: "test" }]);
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
    // The catalog logic lives in scripts/lib/db-checks.ts (shared with pnpm check:db).
    const sql: Sql = async (text, params) => (await h.ownerPool.query(text, params)).rows;
    const owner = (await h.ownerPool.query("SELECT current_user AS u")).rows[0].u;
    const results = await catalogChecks(sql, { ownerRole: owner });
    const names = [
      "gtm tables and sequences: privileges only for owner, gtm_app, gtm_backup",
      "schema gtm: no privilege for PUBLIC or other roles",
    ];
    expect(results.filter((r) => names.includes(r.name))).toEqual(names.map((name) => ({ name, ok: true })));
  });
});

describe("app pool-config with channel_binding=require", () => {
  // Embedded Postgres and CI's Postgres have no TLS, so SCRAM-SHA-256-PLUS itself
  // cannot be exercised here (it needs a TLS session; Neon offers it). These
  // check the URL parameter and the enabled option do not break plain SCRAM.
  it.each([false, true])("connects with enableChannelBinding=%s", async (binding) => {
    const url = new URL(inject("appUrl"));
    url.searchParams.set("channel_binding", "require");
    const config = { ...buildPoolConfig(url.toString(), { vercelEnv: undefined, max: 1 }), enableChannelBinding: binding };
    const pool = new Pool(config);
    try {
      expect((await pool.query("SELECT current_user AS u")).rows[0].u).toBe("gtm_app");
    } finally {
      await pool.end();
    }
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

  it("--google-only: an approved, verified admin with no sign-in method at all, the same create_admin audit and cleared failures", async () => {
    const email = `owner.synthetic+${randomBytes(4).toString("hex")}@gmail.com`;
    await h.ownerPool.query("INSERT INTO gtm.auth_failures (email_hash, count, locked_until) VALUES ($1, 9, now() + interval '1 hour')", [hashEmail(email, h.secret)]);

    const { userId } = await createGoogleOnlyAdmin(h.ownerPool, { email: `  ${email.toUpperCase()} `, name: " Owner " }, h.secret);

    expect(await userRow(h, email)).toMatchObject({ id: userId, name: "Owner", role: "admin", status: "approved", banned: false, ban_reason: null, email_verified: true, must_change_password: false });
    expect((await h.ownerPool.query("SELECT count(*)::int AS n FROM gtm.auth_account WHERE user_id = $1", [userId])).rows[0].n).toBe(0);
    const audit = await h.ownerPool.query("SELECT actor_kind, actor_user_id, action, target_label, detail FROM gtm.user_audit WHERE target_user_id = $1", [userId]);
    // target_label = the stored email, as migration 0008 matches.
    expect(audit.rows).toEqual([{ actor_kind: "script", actor_user_id: null, action: "create_admin", target_label: email, detail: { script: "create-admin", google_only: true } }]);
    expect((await h.ownerPool.query("SELECT 1 FROM gtm.auth_failures WHERE email_hash = $1", [hashEmail(email, h.secret)])).rowCount).toBe(0);
    // No password exists, so no password signs in.
    expect((await signIn(h, email, strongPassword())).status).toBe(401);
  });

  it("a --google-only admin that never signed in can get a fallback password, audited as google_only_fallback (not post-rebuild)", async () => {
    const email = `owner.synthetic+${randomBytes(4).toString("hex")}@gmail.com`;
    const { userId } = await createGoogleOnlyAdmin(h.ownerPool, { email, name: "Owner" }, h.secret);
    const password = strongPassword();
    expect((await createAdmin(h.ownerPool, { email, name: "Owner", password }, h.secret)).userId).toBe(userId);
    expect((await h.ownerPool.query("SELECT provider_id FROM gtm.auth_account WHERE user_id = $1", [userId])).rows).toEqual([{ provider_id: "credential" }]);
    const audit = await h.ownerPool.query("SELECT action, detail FROM gtm.user_audit WHERE target_user_id = $1 ORDER BY created_at", [userId]);
    expect(audit.rows).toEqual([
      { action: "create_admin", detail: { script: "create-admin", google_only: true } },
      { action: "create_admin_password", detail: { script: "create-admin", after: "google_only_fallback" } },
    ]);
    expect(JSON.stringify(audit.rows)).not.toContain(password);
    expect((await signIn(h, email, password)).status).toBe(200);
  });

  it("--google-only refuses a non-@gmail.com address, an existing email (any user) and a short key, writing nothing", async () => {
    const workspace = uniqueEmail("g-only-workspace");
    await expect(createGoogleOnlyAdmin(h.ownerPool, { email: workspace, name: "W" }, h.secret)).rejects.toThrow(/needs an @gmail\.com address/);
    expect(await userRow(h, workspace)).toBeUndefined();

    const gmail = `owner.synthetic+${randomBytes(4).toString("hex")}@gmail.com`;
    await expect(createGoogleOnlyAdmin(h.ownerPool, { email: gmail, name: "G" }, "")).rejects.toThrow(/BETTER_AUTH_SECRET/);
    expect(await userRow(h, gmail)).toBeUndefined();

    const { userId } = await createGoogleOnlyAdmin(h.ownerPool, { email: gmail, name: "G" }, h.secret);
    await expect(createGoogleOnlyAdmin(h.ownerPool, { email: gmail, name: "G2" }, h.secret)).rejects.toThrow(/already exists/);
    const withPassword = `owner.synthetic+${randomBytes(4).toString("hex")}@gmail.com`;
    await createAdmin(h.ownerPool, { email: withPassword, name: "P", password: strongPassword() }, h.secret);
    await expect(createGoogleOnlyAdmin(h.ownerPool, { email: withPassword, name: "P2" }, h.secret)).rejects.toThrow(/already exists/);
    expect((await h.ownerPool.query("SELECT count(*)::int AS n FROM gtm.user_audit WHERE target_user_id = $1", [userId])).rows[0].n).toBe(1);
  });
});
