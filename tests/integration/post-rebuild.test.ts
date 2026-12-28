// post-rebuild (PLAN M0.10, build plan G0a) on a throwaway, freshly migrated
// database, so the shared test users are not touched.
import { randomBytes } from "node:crypto";
import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";
import { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from "vitest";
import { createAdmin, createGoogleOnlyAdmin } from "../../scripts/lib/create-admin-core";
import { runMigrations } from "../../scripts/lib/migrate";
import { POST_REBUILD_BAN_REASON, postRebuild } from "../../scripts/lib/post-rebuild-core";
import { hashEmail } from "@/server/auth/policy";
import { strongPassword, uniqueEmail } from "./helpers";
import { dropDatabaseWhenIdle } from "../support/drop-db";

const admin = new Pool({ connectionString: inject("ownerUrl"), max: 1 });
const dbName = `gtm_rebuild_${randomBytes(4).toString("hex")}`;
const dbUrl = (() => {
  const u = new URL(inject("ownerUrl"));
  u.pathname = `/${dbName}`;
  return u.toString();
})();
let pool: Pool;
const key = randomBytes(32).toString("hex");

beforeAll(async () => {
  await admin.query(`CREATE DATABASE ${dbName}`);
  pool = new Pool({ connectionString: dbUrl, max: 2 });
  await runMigrations(pool, "test");
});
afterAll(async () => {
  await pool.end();
  await dropDatabaseWhenIdle(admin, dbName);
  await admin.end();
});

async function addUser(email: string, role: "admin" | "viewer", status: "approved" | "pending" | "disabled") {
  const { rows } = await pool.query(
    "INSERT INTO gtm.auth_user (name, email, role, status, banned) VALUES ('U', $1, $2, $3, $4) RETURNING id",
    [email, role, status, status !== "approved"],
  );
  const id = rows[0].id as string;
  await pool.query("INSERT INTO gtm.auth_session (token, user_id, expires_at, updated_at) VALUES ($1, $2, now() + interval '1 day', now())", [
    randomBytes(16).toString("hex"),
    id,
  ]);
  return id;
}

const snapshot = async () =>
  (await pool.query("SELECT id, status, banned, ban_reason FROM gtm.auth_user ORDER BY id")).rows as Array<Record<string, unknown>>;
const dataVersion = async () => Number((await pool.query("SELECT data_version FROM gtm.app_meta")).rows[0].data_version);

describe("post-rebuild", () => {
  let keepEmail = "";
  const ids: Record<string, string> = {};

  // Every test starts from the same users (the tests pass in any order, `--sequence.shuffle`).
  beforeEach(async () => {
    await pool.query("TRUNCATE gtm.auth_session, gtm.auth_failures, gtm.user_audit, gtm.auth_account, gtm.auth_user CASCADE");
    keepEmail = uniqueEmail("keeper");
    ids.keep = (await createAdmin(pool, { email: keepEmail, name: "Keeper", password: strongPassword() }, key)).userId;
    await pool.query("INSERT INTO gtm.auth_session (token, user_id, expires_at, updated_at) VALUES ($1, $2, now() + interval '1 day', now())", [
      randomBytes(16).toString("hex"),
      ids.keep,
    ]);
    ids.otherAdmin = await addUser(uniqueEmail("admin2"), "admin", "approved");
    ids.viewer = await addUser(uniqueEmail("viewer"), "viewer", "approved");
    ids.pending = await addUser(uniqueEmail("pending"), "viewer", "pending");
    ids.disabled = await addUser(uniqueEmail("disabled"), "viewer", "disabled");
    ids.lockedAdmin = await addUser(uniqueEmail("locked-admin"), "admin", "disabled");
  });

  it.each([
    ["an unknown email", () => uniqueEmail("nobody")],
    ["a viewer", async () => (await pool.query("SELECT email FROM gtm.auth_user WHERE id = $1", [ids.viewer])).rows[0].email as string],
    ["a pending account", async () => (await pool.query("SELECT email FROM gtm.auth_user WHERE id = $1", [ids.pending])).rows[0].email as string],
    ["a disabled admin", async () => (await pool.query("SELECT email FROM gtm.auth_user WHERE id = $1", [ids.lockedAdmin])).rows[0].email as string],
  ])("refuses %s as --keep and changes nothing", async (_what, email) => {
    const before = { users: await snapshot(), version: await dataVersion() };
    await expect(postRebuild(pool, await email(), key)).rejects.toThrow(/approved, unlocked admin. Nothing was changed/);
    expect({ users: await snapshot(), version: await dataVersion() }).toEqual(before);
  });

  it("disables every other account (other admins too), revokes their sessions, audits, and bumps data_version", async () => {
    await pool.query("INSERT INTO gtm.auth_failures (email_hash, scope, count) VALUES ($1, 'global', 7)", [hashEmail(keepEmail, key)]);
    const versionBefore = await dataVersion();

    const r = await postRebuild(pool, keepEmail.toUpperCase(), key);

    // otherAdmin, viewer, pending change; disabled and lockedAdmin are already disabled + banned.
    // Every session (the kept admin's too) and the kept admin's sign-in methods go (G6 security S1).
    expect(r).toMatchObject({ keptUserId: ids.keep, disabled: 3, sessionsRevoked: 6, accountsRemoved: 1, failuresCleared: 1 });
    expect(r.dataVersion).toBe(versionBefore + 1);
    expect(await dataVersion()).toBe(versionBefore + 1);

    const users = await snapshot();
    for (const u of users) {
      if (u.id === ids.keep) expect(u).toMatchObject({ status: "approved", banned: false });
      else expect(u).toMatchObject({ status: "disabled", banned: true });
      // Invariant (§3.5): status in {pending, disabled} <=> banned.
      expect(u.status !== "approved").toBe(u.banned);
    }
    expect(users.find((u) => u.id === ids.otherAdmin)!.ban_reason).toBe(POST_REBUILD_BAN_REASON);

    const sessions = await pool.query("SELECT user_id FROM gtm.auth_session");
    expect(sessions.rows).toEqual([]);
    expect((await pool.query("SELECT count(*)::int AS n FROM gtm.auth_account WHERE user_id = $1", [ids.keep])).rows[0].n).toBe(0);

    const audit = await pool.query("SELECT actor_kind, actor_user_id, action, target_user_id, detail FROM gtm.user_audit WHERE action LIKE 'post_rebuild%'");
    const disabledTargets = audit.rows.filter((a) => a.action === "post_rebuild_disable").map((a) => a.target_user_id).sort();
    expect(disabledTargets).toEqual([ids.otherAdmin, ids.viewer, ids.pending].sort());
    expect(audit.rows.every((a) => a.actor_kind === "script" && a.actor_user_id === null)).toBe(true);
    expect(audit.rows.find((a) => a.action === "post_rebuild")).toMatchObject({
      target_user_id: ids.keep,
      detail: { script: "post-rebuild", disabled: 3, sessionsRevoked: 6, accountsRemoved: 1, dataVersion: versionBefore + 1 },
    });
    expect((await pool.query("SELECT 1 FROM gtm.auth_failures WHERE email_hash = $1", [hashEmail(keepEmail, key)])).rowCount).toBe(0);

    // Running again changes no account but still raises data_version.
    const again = await postRebuild(pool, keepEmail, key);
    expect(again).toMatchObject({ disabled: 0, sessionsRevoked: 0, accountsRemoved: 0, dataVersion: versionBefore + 2, failuresCleared: 0 });
    // create-admin then gives the kept admin a fresh password (and only then: a second call refuses).
    const pw = strongPassword();
    expect((await createAdmin(pool, { email: keepEmail, name: "Keeper", password: pw }, key)).userId).toBe(ids.keep);
    expect((await pool.query("SELECT provider_id FROM gtm.auth_account WHERE user_id = $1", [ids.keep])).rows).toEqual([{ provider_id: "credential" }]);
    await expect(createAdmin(pool, { email: keepEmail, name: "Keeper", password: strongPassword() }, key)).rejects.toThrow(/already exists/);
    await expect(createAdmin(pool, { email: (await pool.query("SELECT email FROM gtm.auth_user WHERE id = $1", [ids.viewer])).rows[0].email, name: "V", password: strongPassword() }, key)).rejects.toThrow(/already exists/);
  });

  it("a --google-only admin is kept by post-rebuild (nothing to remove) and can then get a fallback password; the command checks before writing", async () => {
    const repo = path.resolve(import.meta.dirname, "../..");
    const createAdminCli = (args: string[]) =>
      promisify(execFile)(process.execPath, ["--import", "tsx", "scripts/create-admin.ts", ...args], {
        cwd: repo,
        env: { NODE_ENV: "test", PATH: process.env.PATH, HOME: process.env.HOME, GTM_LOCAL_DATABASE_URL: dbUrl, BETTER_AUTH_SECRET: key },
      });
    const email = `owner.synthetic+${randomBytes(4).toString("hex")}@gmail.com`;
    // Refused before the database is opened: not @gmail.com, a password-mode flag, or no terminal to retype the email in.
    await expect(createAdminCli(["--google-only", "--email", uniqueEmail("g-only"), "--name", "W"])).rejects.toMatchObject({ stderr: expect.stringMatching(/needs an @gmail\.com address/) });
    await expect(createAdminCli(["--email", email])).rejects.toMatchObject({ stderr: expect.stringMatching(/go with --google-only/) });
    await expect(createAdminCli([])).rejects.toMatchObject({ stderr: expect.stringMatching(/interactive terminal/) });
    await expect(createAdminCli(["--google-only", "--email", email, "--name", "Owner Synthetic"])).rejects.toMatchObject({ stderr: expect.stringMatching(/interactive terminal \(the email is retyped/) });
    expect((await pool.query("SELECT 1 FROM gtm.auth_user WHERE email = $1", [email])).rowCount).toBe(0);
    await createGoogleOnlyAdmin(pool, { email, name: "Owner Synthetic" }, key);
    const id = (await pool.query("SELECT id FROM gtm.auth_user WHERE email = $1 AND role = 'admin' AND status = 'approved' AND NOT banned AND email_verified", [email])).rows[0].id as string;
    expect((await pool.query("SELECT count(*)::int AS n FROM gtm.auth_account WHERE user_id = $1", [id])).rows[0].n).toBe(0);

    // post-rebuild keeps it like any approved admin: it had no sign-in method to remove.
    const r = await postRebuild(pool, email, key);
    expect(r).toMatchObject({ keptUserId: id, accountsRemoved: 0 });
    expect((await pool.query("SELECT id FROM gtm.auth_user WHERE status = 'approved'")).rows).toEqual([{ id }]);
    // Without any sign-in method, create-admin's password mode (same email) adds a fallback password, once.
    expect((await createAdmin(pool, { email, name: "Owner Synthetic", password: strongPassword() }, key)).userId).toBe(id);
    expect((await pool.query("SELECT provider_id FROM gtm.auth_account WHERE user_id = $1", [id])).rows).toEqual([{ provider_id: "credential" }]);
    await expect(createAdmin(pool, { email, name: "Owner Synthetic", password: strongPassword() }, key)).rejects.toThrow(/already exists/);
    expect((await pool.query("SELECT action, detail FROM gtm.user_audit WHERE target_user_id = $1 AND action LIKE 'create_admin%' ORDER BY created_at", [id])).rows).toEqual([
      { action: "create_admin", detail: { script: "create-admin", google_only: true } },
      { action: "create_admin_password", detail: { script: "create-admin", after: "post-rebuild" } },
    ]);
  });

  it("the command needs --keep and an explicit --target, and runs against a local database", async () => {
    const repo = path.resolve(import.meta.dirname, "../..");
    const run = (args: string[]) =>
      promisify(execFile)(process.execPath, ["--import", "tsx", "scripts/post-rebuild.ts", ...args], {
        cwd: repo,
        env: { NODE_ENV: "test", PATH: process.env.PATH, HOME: process.env.HOME, GTM_LOCAL_DATABASE_URL: dbUrl, BETTER_AUTH_SECRET: key },
      });
    await expect(run(["--target", "local"])).rejects.toMatchObject({ stderr: expect.stringMatching(/Usage/) });
    await expect(run(["--keep", keepEmail])).rejects.toMatchObject({ stderr: expect.stringMatching(/--target/) });
    const before = await dataVersion();
    const { stdout, stderr } = await run(["--target", "local", "--keep", keepEmail]);
    expect(stdout).toMatch(/Disabled 3 other account\(s\)/);
    // No counters left for the kept email: the CLI warns about a possible HMAC key mismatch.
    expect(stderr).toMatch(/WARNING: 0 failure counters cleared.*gtm-auth-secret may differ/);
    await pool.query("INSERT INTO gtm.auth_failures (email_hash, scope, count) VALUES ($1, 'global', 3)", [hashEmail(keepEmail, key)]);
    const second = await run(["--target", "local", "--keep", keepEmail]);
    expect(second.stdout).toMatch(/Cleared 1 failure counter/);
    expect(second.stderr).not.toMatch(/WARNING/);
    expect(await dataVersion()).toBe(before + 2);
  });
});
