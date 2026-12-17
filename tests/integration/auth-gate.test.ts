// Gate M0.3 and §3.5: registration, approval, disabling, input:false fields,
// disabled endpoints. Runs through the Better Auth handler as gtm_app.
import { afterAll, describe, expect, it } from "vitest";
import { applyAccess } from "@/server/auth/apply-access";
import { MESSAGES } from "@/server/auth/policy";
import { DISABLED_AUTH_PATHS } from "@/server/auth/registry";
import {
  approve,
  call,
  harness,
  registeredApprovedUser,
  signIn,
  signUp,
  strongPassword,
  uniqueEmail,
  userRow,
} from "./helpers";

const h = harness();
afterAll(() => h.close());

async function sessionUser(cookie: string | null) {
  const res = await call(h.auth, "GET", "/get-session", { cookie });
  return (res.body?.user ?? null) as Parameters<typeof applyAccess>[1];
}

describe("registration and approval gate", () => {
  it("a new registration is pending, banned and cannot sign in until approved", async () => {
    const email = uniqueEmail("gate");
    const password = strongPassword();
    const reg = await signUp(h, email, password);
    expect(reg.status).toBe(200);
    expect(reg.cookie).toBeNull(); // autoSignIn: false

    const row = await userRow(h, email);
    expect(row).toMatchObject({ status: "pending", banned: true, ban_reason: "pending", role: "viewer" });

    const pending = await signIn(h, email, password);
    expect(pending.status).toBe(403);
    expect(pending.body?.message).toBe(MESSAGES.notActive);
    expect(pending.cookie).toBeNull();

    await approve(h, email);
    const ok = await signIn(h, email, password);
    expect(ok.status).toBe(200);
    expect(ok.cookie).toMatch(/^better-auth\.session_token=/);
    const user = await sessionUser(ok.cookie);
    expect(user?.email).toBe(email);
  });

  it("wrong password and unknown email get the same generic message; the pending message needs the right password", async () => {
    const email = uniqueEmail("generic");
    const password = strongPassword();
    await signUp(h, email, password);
    const wrong = await signIn(h, email, strongPassword());
    const unknown = await signIn(h, uniqueEmail("nobody"), password);
    expect(wrong.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(wrong.body?.message).toBe(unknown.body?.message);
    expect(String(wrong.body?.message)).not.toMatch(/pending|disabled/i);
  });

  it("a disabled user cannot sign in and their live sessions are revoked by the guard", async () => {
    const { email, password } = await registeredApprovedUser(h, "disable");
    const first = await signIn(h, email, password);
    expect(first.status).toBe(200);
    const userBefore = await sessionUser(first.cookie);
    expect(await applyAccess(h.appDb, userBefore, {})).toEqual({ kind: "ok", role: "viewer" });

    // Disable without touching sessions (worst case: only the guard can catch it).
    await h.ownerPool.query(
      "UPDATE gtm.auth_user SET status = 'disabled', banned = true, ban_reason = 'disabled' WHERE email = $1",
      [email],
    );
    const again = await signIn(h, email, password);
    expect(again.status).toBe(403);
    expect(again.body?.message).toBe(MESSAGES.notActive);

    // Next request: no cookie cache, so the session lookup sees the new status; the guard revokes.
    const userAfter = await sessionUser(first.cookie);
    expect(userAfter?.status).toBe("disabled");
    expect(await applyAccess(h.appDb, userAfter, {})).toEqual({ kind: "revoke" });
    const { rows } = await h.ownerPool.query(
      "SELECT count(*)::int AS n FROM gtm.auth_session s JOIN gtm.auth_user u ON u.id = s.user_id WHERE u.email = $1",
      [email],
    );
    expect(rows[0].n).toBe(0);
    expect(await sessionUser(first.cookie)).toBeNull();
  });

  it("the database refuses a status/ban mismatch", async () => {
    const { email } = await registeredApprovedUser(h, "invariant");
    await expect(
      h.ownerPool.query("UPDATE gtm.auth_user SET status = 'disabled' WHERE email = $1", [email]),
    ).rejects.toThrow(/auth_user_status_ban/);
  });
});

describe("client cannot set protected fields (input: false)", () => {
  const forged = {
    role: "admin",
    status: "approved",
    banned: false,
    banReason: null,
    mustChangePassword: false,
    tempPasswordExpiresAt: null,
  };

  // Better Auth either rejects the field (400 FIELD_NOT_ALLOWED) or replaces it
  // with the default; both are fine as long as the stored row is untouched.
  it.each(Object.entries(forged))("sign-up cannot set %s", async (field, value) => {
    const email = uniqueEmail("forge");
    const res = await signUp(h, email, strongPassword(), { [field]: value });
    const row = await userRow(h, email);
    if (res.status === 400) {
      expect(res.body?.code).toBe("FIELD_NOT_ALLOWED");
      expect(row).toBeUndefined();
      return;
    }
    expect(res.status).toBe(200);
    expect(row).toMatchObject({
      role: "viewer",
      status: "pending",
      banned: true,
      ban_reason: "pending",
      must_change_password: false,
      temp_password_expires_at: null,
    });
  });

  it("update-user is not reachable at all", async () => {
    const { email, password } = await registeredApprovedUser(h, "forge-update");
    const login = await signIn(h, email, password);
    const res = await call(h.auth, "POST", "/update-user", { cookie: login.cookie, body: { name: "x", role: "admin" } });
    expect(res.status).toBe(404);
    expect(await userRow(h, email)).toMatchObject({ name: "Test User", role: "viewer", status: "approved" });
  });
});

describe("disabled endpoints", () => {
  it.each(DISABLED_AUTH_PATHS.map((p) => [p]))("%s answers 404", async (p) => {
    const post = await call(h.auth, "POST", p, { body: {} });
    const get = await call(h.auth, "GET", p);
    expect(post.status).toBe(404);
    expect(get.status).toBe(404);
  });

  it("admin endpoints answer 404 even for a signed-in admin", async () => {
    const { email, password } = await registeredApprovedUser(h, "admin404");
    await h.ownerPool.query("UPDATE gtm.auth_user SET role = 'admin' WHERE email = $1", [email]);
    const login = await signIn(h, email, password);
    expect(login.status).toBe(200);
    for (const p of ["/admin/list-users", "/admin/impersonate-user", "/admin/set-role", "/admin/create-user"]) {
      const res = await call(h.auth, "POST", p, { cookie: login.cookie, body: {} });
      expect(res.status, p).toBe(404);
    }
  });

  it("parameterised paths are rejected by the allow-list hook", async () => {
    expect((await call(h.auth, "GET", "/callback/google")).status).toBe(404);
    expect((await call(h.auth, "GET", "/reset-password/some-token")).status).toBe(404);
  });

  it("change-password is not an HTTP endpoint (Server Action only)", async () => {
    const { email, password } = await registeredApprovedUser(h, "cp404");
    const login = await signIn(h, email, password);
    const res = await call(h.auth, "POST", "/change-password", {
      cookie: login.cookie,
      body: { currentPassword: password, newPassword: strongPassword() },
    });
    expect(res.status).toBe(404);
    expect((await signIn(h, email, password)).status).toBe(200);
  });

  it("enabled paths still work", async () => {
    expect((await call(h.auth, "GET", "/ok")).status).toBe(200);
  });
});
