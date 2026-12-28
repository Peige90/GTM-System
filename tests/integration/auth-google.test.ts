// Google sign-in and Remember me (user decision 27/12), through the Better Auth
// handler as gtm_app. Google's token endpoint is mocked (no network): the
// callback receives an ID token the test builds for each profile.
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applyAccess } from "@/server/auth/apply-access";
import { MAX_SESSION_AGE_MS, SESSION_EXPIRES_IN_S } from "@/server/auth/policy";
import { createAdmin, createGoogleOnlyAdmin } from "../../scripts/lib/create-admin-core";
import {
  BASE_URL,
  TEST_GOOGLE,
  approve,
  call,
  freshIp,
  harness,
  registeredApprovedUser,
  signIn,
  signUp,
  strongPassword,
  uniqueEmail,
  userRow,
} from "./helpers";

const ALLOWED_ADMIN_SUB = "100000000000000000042";
const h = harness({ google: true });
const allow = harness({ google: true, googleAdminSubs: [ALLOWED_ADMIN_SUB] });
const off = harness();
afterAll(async () => {
  await h.close();
  await allow.close();
  await off.close();
});

type Profile = { sub: string; email: string; email_verified: boolean; name: string };

const b64url = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");
/** Unsigned-looking ID token as the token endpoint would return it (the callback decodes, it does not re-verify, a token it fetched itself). */
function idToken(p: Profile): string {
  const now = Math.floor(Date.now() / 1000);
  const claims = { iss: "https://accounts.google.com", aud: TEST_GOOGLE.clientId, iat: now, exp: now + 3600, picture: "https://example.test/p.png", ...p };
  return `${b64url({ alg: "RS256", kid: "test", typ: "JWT" })}.${b64url(claims)}.${randomBytes(16).toString("base64url")}`;
}

let tokenProfile: Profile | null = null;
const tokenRequests: URLSearchParams[] = [];
beforeEach(() => {
  tokenProfile = null;
  tokenRequests.length = 0;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url !== "https://oauth2.googleapis.com/token" || !tokenProfile) throw new Error(`unexpected network call: ${url}`);
    tokenRequests.push(new URLSearchParams(String(init?.body ?? "")));
    return Response.json({ access_token: "ya29.test-access", id_token: idToken(tokenProfile), token_type: "Bearer", expires_in: 3599, scope: "openid email profile" });
  });
});
afterEach(() => vi.restoreAllMocks());

function profile(email: string, verified = true): Profile {
  return { sub: String(Date.now()) + randomBytes(4).readUInt32BE(0), email, email_verified: verified, name: "Gia Google" };
}

type Raw = { status: number; location: string | null; setCookies: string[]; body: Record<string, unknown> | null };

async function raw(auth: typeof h.auth, method: "GET" | "POST", path: string, opts: { body?: unknown; ip: string; cookies?: string[] }): Promise<Raw> {
  const headers = new Headers({ origin: BASE_URL, "x-forwarded-for": opts.ip });
  if (opts.body !== undefined) headers.set("content-type", "application/json");
  if (opts.cookies?.length) headers.set("cookie", opts.cookies.join("; "));
  const res = await auth.handler(new Request(`${BASE_URL}/api/auth${path}`, { method, headers, body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined }));
  const text = await res.text();
  let body: Record<string, unknown> | null = null;
  try {
    body = text ? (JSON.parse(text) as Record<string, unknown>) : null;
  } catch {
    body = null;
  }
  return { status: res.status, location: res.headers.get("location"), setCookies: res.headers.getSetCookie(), body };
}

/** name=value pairs a browser would keep from Set-Cookie headers (expired ones dropped). */
function jar(setCookies: string[]): string[] {
  return setCookies.filter((c) => !/;\s*max-age=0/i.test(c)).map((c) => c.split(";")[0]!);
}

const startBody = (rememberMe?: boolean) => ({
  provider: "google",
  callbackURL: "/",
  errorCallbackURL: "/login",
  disableRedirect: true,
  ...(rememberMe === undefined ? {} : { additionalData: { rememberMe } }),
});

/** The whole round trip: start, "Google" redirects back with a code, callback. */
async function googleSignIn(p: Profile, rememberMe?: boolean, auth = h.auth) {
  const ip = freshIp();
  const start = await raw(auth, "POST", "/sign-in/social", { body: startBody(rememberMe), ip });
  expect(start.status, JSON.stringify(start.body)).toBe(200);
  const url = new URL(String(start.body?.url));
  expect(url.origin + url.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
  expect(url.searchParams.get("redirect_uri")).toBe(`${BASE_URL}/api/auth/callback/google`);
  expect(url.searchParams.get("scope")?.split(" ").sort()).toEqual(["email", "openid", "profile"]);
  tokenProfile = p;
  const cb = await raw(auth, "GET", `/callback/google?code=test-code&state=${encodeURIComponent(url.searchParams.get("state")!)}`, { ip, cookies: jar(start.setCookies) });
  const session = cb.setCookies.find((c) => c.startsWith("better-auth.session_token=") && !/max-age=0/i.test(c)) ?? null;
  return { start, cb, session, sessionPair: session?.split(";")[0] ?? null, error: cb.location ? new URL(cb.location, BASE_URL).searchParams.get("error") : null };
}

async function accounts(userId: string) {
  const { rows } = await h.ownerPool.query("SELECT provider_id, account_id, access_token, refresh_token, id_token, password FROM gtm.auth_account WHERE user_id = $1 ORDER BY provider_id", [userId]);
  return rows as { provider_id: string; account_id: string; access_token: string | null; refresh_token: string | null; id_token: string | null; password: string | null }[];
}

async function audits(userId: string) {
  const { rows } = await h.ownerPool.query("SELECT actor_kind, actor_user_id, action, detail FROM gtm.user_audit WHERE target_user_id = $1 ORDER BY created_at", [userId]);
  return rows as { actor_kind: string; actor_user_id: string; action: string; detail: Record<string, unknown> }[];
}

async function sessionUser(cookie: string | null) {
  const res = await call(h.auth, "GET", "/get-session", { cookie });
  return (res.body?.user ?? null) as Parameters<typeof applyAccess>[1];
}

const NOT_ACTIVE = /^(ACCOUNT_NOT_ACTIVE|BANNED_USER)$/;

describe("Google sign-in: new user", () => {
  it("a first Google sign-in creates a pending viewer that cannot get in; after approval it can", async () => {
    const email = uniqueEmail("g-new");
    const p = profile(email);
    const first = await googleSignIn(p);
    expect(first.cb.status).toBe(302);
    expect(first.cb.location).toMatch(/^\/login\?/);
    expect(first.error).toMatch(NOT_ACTIVE);
    expect(first.session).toBeNull();
    expect(tokenRequests[0]?.get("client_secret")).toBe(TEST_GOOGLE.clientSecret);
    expect(tokenRequests[0]?.get("code")).toBe("test-code");

    const row = await userRow(h, email);
    expect(row).toMatchObject({ status: "pending", banned: true, ban_reason: "pending", role: "viewer", email_verified: true, image: null });
    const id = String(row!.id);
    const accs = await accounts(id);
    expect(accs.map((a) => a.provider_id)).toEqual(["google"]);
    // OAuth tokens are not stored.
    expect(accs[0]).toMatchObject({ access_token: null, refresh_token: null, id_token: null, password: null });
    expect(await audits(id)).toEqual([expect.objectContaining({ actor_kind: "user", actor_user_id: id, action: "sign_up_with_google" })]);

    await approve(h, email);
    expect(accs[0]!.account_id).toBe(p.sub);
    const ok = await googleSignIn(p);
    expect(ok.cb.status).toBe(302);
    expect(ok.cb.location).toBe("/");
    expect(ok.sessionPair).toMatch(/^better-auth\.session_token=/);
    const user = await sessionUser(ok.sessionPair);
    expect(user?.id).toBe(id);
    expect(await applyAccess(h.appDb, user, {})).toEqual({ kind: "ok", role: "viewer" });
    // A returning sign-in neither adds an account nor stores tokens.
    expect((await accounts(id)).map((a) => [a.provider_id, a.access_token, a.id_token])).toEqual([["google", null, null]]);
  });

  it("an unverified Google email creates nothing", async () => {
    const email = uniqueEmail("g-unverified-new");
    const res = await googleSignIn(profile(email, false));
    expect(res.error).toBe("GOOGLE_EMAIL_NOT_VERIFIED");
    expect(res.session).toBeNull();
    expect(await userRow(h, email)).toBeUndefined();
  });
});

describe("Google sign-in: linking", () => {
  async function sessionCount(userId: string) {
    const { rows } = await h.ownerPool.query("SELECT count(*)::int AS n FROM gtm.auth_session WHERE user_id = $1", [userId]);
    return rows[0].n as number;
  }

  it("an approved email/password squatter: the real owner's Google sign-in links, removes the password and every old session", async () => {
    const { email, password } = await registeredApprovedUser(h, "g-squat-approved");
    const squatter = await signIn(h, email, password);
    expect(squatter.status).toBe(200);
    const before = await userRow(h, email);
    const id = String(before!.id);
    expect(before).toMatchObject({ email_verified: false });

    const res = await googleSignIn(profile(email.toUpperCase()));
    expect(res.cb.location).toBe("/");
    const user = await sessionUser(res.sessionPair);
    expect(user?.id).toBe(id);
    expect(await applyAccess(h.appDb, user, {})).toEqual({ kind: "ok", role: "viewer" });
    const { rows } = await h.ownerPool.query("SELECT count(*)::int AS n FROM gtm.auth_user WHERE lower(email) = lower($1)", [email]);
    expect(rows[0].n).toBe(1);
    expect((await accounts(id)).map((a) => a.provider_id)).toEqual(["google"]);
    expect(await userRow(h, email)).toMatchObject({ role: "viewer", status: "approved", email_verified: true });
    expect(await audits(id)).toEqual([expect.objectContaining({ action: "link_google", detail: { provider: "google", status: "approved", passwordRemoved: true, sessionsRevoked: 1 } })]);
    // The squatter's password and session no longer work; the owner's Google session does.
    expect((await signIn(h, email, password)).status).toBe(401);
    expect(await sessionUser(squatter.cookie)).toBeNull();
    expect(await sessionCount(id)).toBe(1);
  });

  it("a user whose email is already verified (create-admin, @gmail.com) is linked keeping the password and sessions", async () => {
    const email = `g-admin-${randomBytes(4).toString("hex")}@gmail.com`;
    const password = strongPassword();
    const { userId } = await createAdmin(h.ownerPool, { email, name: "Script Admin", password }, h.secret);
    expect(await userRow(h, email)).toMatchObject({ email_verified: true, role: "admin" });
    const pw = await signIn(h, email, password);
    expect(pw.status).toBe(200);
    const res = await googleSignIn(profile(email));
    const user = await sessionUser(res.sessionPair);
    expect(user?.id).toBe(userId);
    expect(await applyAccess(h.appDb, user, { admin: true })).toEqual({ kind: "ok", role: "admin" });
    expect((await accounts(userId)).map((a) => a.provider_id)).toEqual(["credential", "google"]);
    expect((await signIn(h, email, password)).status).toBe(200);
    expect(await sessionUser(pw.cookie)).not.toBeNull();
    expect((await audits(userId)).map((a) => [a.action, a.detail.passwordRemoved ?? null])).toEqual([
      ["create_admin", null],
      ["link_google", false],
    ]);
  });

  it("a --google-only admin: the first Google sign-in links into it (same user, admin, no pending, no password); a password never signs in", async () => {
    const email = `owner.synthetic+${randomBytes(4).toString("hex")}@gmail.com`;
    const { userId } = await createGoogleOnlyAdmin(h.ownerPool, { email, name: "Owner Synthetic" }, h.secret);
    expect((await signIn(h, email, strongPassword())).status).toBe(401);

    const p = profile(email);
    const res = await googleSignIn(p);
    expect(res.cb.location).toBe("/");
    const user = await sessionUser(res.sessionPair);
    expect(user?.id).toBe(userId);
    expect(await applyAccess(h.appDb, user, { admin: true })).toEqual({ kind: "ok", role: "admin" });
    expect(await userRow(h, email)).toMatchObject({ id: userId, role: "admin", status: "approved", banned: false, ban_reason: null, email_verified: true });
    expect((await h.ownerPool.query("SELECT count(*)::int AS n FROM gtm.auth_user WHERE lower(email) = $1", [email])).rows[0].n).toBe(1);
    expect((await accounts(userId)).map((a) => [a.provider_id, a.account_id, a.password])).toEqual([["google", p.sub, null]]);
    expect((await audits(userId)).map((a) => [a.action, a.actor_kind, a.detail])).toEqual([
      ["create_admin", "script", { script: "create-admin", google_only: true }],
      ["link_google", "user", { provider: "google", status: "approved", passwordRemoved: false, sessionsRevoked: 0 }],
    ]);
    // Still no password after the link; a returning Google sign-in adds nothing.
    expect((await signIn(h, email, strongPassword())).status).toBe(401);
    expect((await sessionUser((await googleSignIn(p)).sessionPair))?.id).toBe(userId);
    expect((await accounts(userId)).map((a) => a.provider_id)).toEqual(["google"]);
    // Once Google is linked, create-admin's password mode refuses (its re-password path needs no sign-in method left).
    await expect(createAdmin(h.ownerPool, { email, name: "Owner Synthetic", password: strongPassword() }, h.secret)).rejects.toThrow(/already exists/);

    // What post-rebuild leaves for a kept admin (every session and every sign-in method gone): the next Google sign-in links again.
    await h.ownerPool.query("DELETE FROM gtm.auth_session WHERE user_id = $1", [userId]);
    await h.ownerPool.query("DELETE FROM gtm.auth_account WHERE user_id = $1", [userId]);
    const again = await googleSignIn(p);
    expect(again.cb.location).toBe("/");
    expect((await sessionUser(again.sessionPair))?.role).toBe("admin");
    expect((await sessionUser(again.sessionPair))?.id).toBe(userId);
    expect((await accounts(userId)).map((a) => a.provider_id)).toEqual(["google"]);
  });

  it("an admin outside @gmail.com is not linked unless its Google sub is on GOOGLE_ADMIN_SUBS", async () => {
    const email = uniqueEmail("g-admin-workspace");
    const password = strongPassword();
    const { userId } = await createAdmin(h.ownerPool, { email, name: "Workspace Admin", password }, h.secret);
    const refused = await googleSignIn({ ...profile(email), sub: ALLOWED_ADMIN_SUB });
    expect(refused.error).toBe("GOOGLE_ADMIN_LINK_REFUSED");
    expect(refused.session).toBeNull();
    expect((await accounts(userId)).map((a) => a.provider_id)).toEqual(["credential"]);
    expect((await audits(userId)).map((a) => [a.action, a.actor_kind])).toEqual([
      ["create_admin", "script"],
      ["google_admin_link_refused", "system"],
    ]);
    expect((await signIn(h, email, password)).status).toBe(200);

    // A different sub is refused even where an allowlist exists; the listed one is linked.
    expect((await googleSignIn(profile(email), undefined, allow.auth)).error).toBe("GOOGLE_ADMIN_LINK_REFUSED");
    const ok = await googleSignIn({ ...profile(email), sub: ALLOWED_ADMIN_SUB }, undefined, allow.auth);
    expect(ok.cb.location).toBe("/");
    // The allowlist harness signs cookies with its own secret.
    expect(((await call(allow.auth, "GET", "/get-session", { cookie: ok.sessionPair })).body?.user as { role?: string } | undefined)?.role).toBe("admin");
    expect((await accounts(userId)).map((a) => a.provider_id)).toEqual(["credential", "google"]);

    // The sub taken off the list (a server without it): the linked admin gets no Google session; the password still works.
    const removed = await googleSignIn({ ...profile(email), sub: ALLOWED_ADMIN_SUB });
    expect(removed.error).toBe("GOOGLE_ADMIN_LINK_REFUSED");
    expect(removed.session).toBeNull();
    expect((await audits(userId)).map((a) => a.action)).toContain("google_admin_sign_in_refused");
    expect((await signIn(h, email, password)).status).toBe(200);
  });

  it("a Workspace viewer who linked Google and is then promoted to admin gets no Google session; a @gmail.com admin still does", async () => {
    const { email } = await registeredApprovedUser(h, "g-promoted");
    const p = profile(email);
    expect((await googleSignIn(p)).cb.location).toBe("/");
    await h.ownerPool.query("UPDATE gtm.auth_user SET role = 'admin' WHERE email = $1", [email]);
    const refused = await googleSignIn(p);
    expect(refused.error).toBe("GOOGLE_ADMIN_LINK_REFUSED");
    expect(refused.session).toBeNull();
    const id = String((await userRow(h, email))!.id);
    expect((await audits(id)).map((a) => [a.action, a.actor_kind])).toContainEqual(["google_admin_sign_in_refused", "system"]);

    const gmail = `g-promoted-${randomBytes(4).toString("hex")}@gmail.com`;
    await createAdmin(h.ownerPool, { email: gmail, name: "Gmail Admin", password: strongPassword() }, h.secret);
    const g = profile(gmail);
    for (let i = 0; i < 2; i++) {
      const ok = await googleSignIn(g);
      expect(ok.cb.location).toBe("/");
      expect((await sessionUser(ok.sessionPair))?.role).toBe("admin");
    }
  });

  it("a password sign-in whose password row vanished after the check (a Google link in between) gets no session", async () => {
    const { email, password } = await registeredApprovedUser(h, "g-race");
    const ctx = await h.auth.$context;
    const verify = ctx.password.verify;
    const spy = vi.spyOn(ctx.password, "verify").mockImplementation(async (args) => {
      const ok = await verify(args);
      await h.ownerPool.query("DELETE FROM gtm.auth_account a USING gtm.auth_user u WHERE u.id = a.user_id AND u.email = $1 AND a.provider_id = 'credential'", [email]);
      return ok;
    });
    try {
      const res = await signIn(h, email, password);
      expect(spy).toHaveBeenCalled();
      expect(res.status).toBe(401);
      expect(res.cookie).toBeNull();
    } finally {
      spy.mockRestore();
    }
  });

  it("a provider identity can be stored only once (unique provider_id, account_id)", async () => {
    const a = await registeredApprovedUser(h, "uniq-a");
    const b = await registeredApprovedUser(h, "uniq-b");
    const ids = await Promise.all([a, b].map(async (u) => String((await userRow(h, u.email))!.id)));
    const sub = `9${Date.now()}`;
    const insert = (userId: string) =>
      h.ownerPool.query("INSERT INTO gtm.auth_account (account_id, provider_id, user_id, created_at, updated_at) VALUES ($1, 'google', $2, now(), now())", [sub, userId]);
    await insert(ids[0]!);
    await expect(insert(ids[1]!)).rejects.toThrow(/auth_account_provider_account_unique/);
  });

  it("a failure inside the link step links nothing and removes nothing (one transaction, before the insert)", async () => {
    const { email, password } = await registeredApprovedUser(h, "g-fail");
    const squatter = await signIn(h, email, password);
    const id = String((await userRow(h, email))!.id);
    // The audit insert at the end of the link transaction fails.
    await h.ownerPool.query("REVOKE INSERT ON gtm.user_audit FROM gtm_app");
    let res: Awaited<ReturnType<typeof googleSignIn>>;
    try {
      res = await googleSignIn(profile(email));
    } finally {
      await h.ownerPool.query("GRANT INSERT ON gtm.user_audit TO gtm_app");
    }
    expect(res.session).toBeNull();
    expect(res.error).toBeTruthy();
    expect((await accounts(id)).map((a) => a.provider_id)).toEqual(["credential"]);
    expect(await sessionUser(squatter.cookie)).not.toBeNull();
    expect((await signIn(h, email, password)).status).toBe(200);
  });

  it("does not link, and refuses, when Google has not verified the email", async () => {
    const { email } = await registeredApprovedUser(h, "g-unverified");
    const res = await googleSignIn(profile(email, false));
    expect(res.session).toBeNull();
    expect(res.error).toMatch(/^(account_not_linked|GOOGLE_EMAIL_NOT_VERIFIED)$/);
    const row = await userRow(h, email);
    expect((await accounts(String(row!.id))).map((a) => a.provider_id)).toEqual(["credential"]);
  });

  it("linking into a pending account removes its password; the account stays pending", async () => {
    const email = uniqueEmail("g-squat");
    const password = strongPassword();
    expect((await signUp(h, email, password)).status).toBe(200);
    const res = await googleSignIn(profile(email));
    expect(res.error).toMatch(NOT_ACTIVE);
    const row = await userRow(h, email);
    expect(row).toMatchObject({ status: "pending", banned: true });
    expect((await accounts(String(row!.id))).map((a) => a.provider_id)).toEqual(["google"]);
    expect(await audits(String(row!.id))).toEqual([expect.objectContaining({ action: "link_google", detail: { provider: "google", status: "pending", passwordRemoved: true, sessionsRevoked: 0 } })]);
    await approve(h, email);
    expect((await signIn(h, email, password)).status).toBe(401);
  });

  it("migration 0008 marks only admins made by create-admin as verified (step 2)", async () => {
    const sql = readFileSync(path.resolve(import.meta.dirname, "../../drizzle/0008_google_sign_in.sql"), "utf8").split("--> statement-breakpoint")[1]!;
    const scriptAdmin = `m-script-${randomBytes(4).toString("hex")}@example.test`;
    const { userId } = await createAdmin(h.ownerPool, { email: scriptAdmin, name: "Old Script Admin", password: strongPassword() }, h.secret);
    await h.ownerPool.query("UPDATE gtm.auth_user SET email_verified = false WHERE id = $1", [userId]);
    const promoted = await registeredApprovedUser(h, "m-promoted");
    await h.ownerPool.query("UPDATE gtm.auth_user SET role = 'admin' WHERE email = $1", [promoted.email]);
    const viewer = await registeredApprovedUser(h, "m-viewer");
    const googleOnly = `owner.synthetic+${randomBytes(4).toString("hex")}@gmail.com`;
    const g = await createGoogleOnlyAdmin(h.ownerPool, { email: googleOnly, name: "Google-only Admin" }, h.secret);
    await h.ownerPool.query("UPDATE gtm.auth_user SET email_verified = false WHERE id = $1", [g.userId]);
    await h.ownerPool.query(sql);
    await h.ownerPool.query(sql);
    expect(await userRow(h, scriptAdmin)).toMatchObject({ email_verified: true });
    expect(await userRow(h, googleOnly)).toMatchObject({ email_verified: true });
    expect(await userRow(h, promoted.email)).toMatchObject({ email_verified: false });
    expect(await userRow(h, viewer.email)).toMatchObject({ email_verified: false });
  });
});

describe("absolute session lifetime", () => {
  it("the guard refuses and deletes a session older than 90 days, leaving the user's other sessions", async () => {
    const { email, password } = await registeredApprovedUser(h, "abs-age");
    const old = await signIn(h, email, password);
    const fresh = await signIn(h, email, password);
    const token = decodeURIComponent(old.cookie!.split("=")[1]!).split(".")[0];
    await h.ownerPool.query("UPDATE gtm.auth_session SET created_at = now() - $2::interval WHERE token = $1", [token, `${MAX_SESSION_AGE_MS / 1000 + 60} seconds`]);
    const res = await call(h.auth, "GET", "/get-session", { cookie: old.cookie });
    const session = res.body?.session as { id: string; createdAt: string };
    expect(await applyAccess(h.appDb, res.body?.user as never, {}, new Date(), session)).toEqual({ kind: "session_too_old" });
    expect(await sessionUser(old.cookie)).toBeNull();
    expect(await sessionUser(fresh.cookie)).not.toBeNull();
  });
});

describe("Google sign-in: access rules still apply", () => {
  it("a disabled user is refused, and a live Google session is revoked by the guard once disabled", async () => {
    const { email } = await registeredApprovedUser(h, "g-disabled");
    const p = profile(email);
    const ok = await googleSignIn(p);
    const live = await sessionUser(ok.sessionPair);
    expect(await applyAccess(h.appDb, live, {})).toEqual({ kind: "ok", role: "viewer" });

    await h.ownerPool.query("UPDATE gtm.auth_user SET status = 'disabled', banned = true, ban_reason = 'disabled' WHERE email = $1", [email]);
    expect(await applyAccess(h.appDb, await sessionUser(ok.sessionPair), {})).toEqual({ kind: "revoke" });
    expect(await sessionUser(ok.sessionPair)).toBeNull();
    const again = await googleSignIn(p);
    expect(again.error).toMatch(NOT_ACTIVE);
    expect(again.session).toBeNull();
  });

  it("the social sign-in path takes only the app's own request shape", async () => {
    const ip = freshIp();
    const bad = [
      { ...startBody(), provider: "github" },
      { ...startBody(), callbackURL: "https://evil.example/" },
      { ...startBody(), errorCallbackURL: "/accounts" },
      { ...startBody(), idToken: { token: "x" } },
      { ...startBody(), scopes: ["https://www.googleapis.com/auth/drive"] },
      { ...startBody(), additionalData: { rememberMe: false, other: 1 } },
      { ...startBody(), additionalData: { rememberMe: "no" } },
    ];
    for (const body of bad) expect((await raw(h.auth, "POST", "/sign-in/social", { body, ip: freshIp() })).status, JSON.stringify(body)).toBe(400);
    expect((await raw(h.auth, "GET", "/callback/github?code=x&state=y", { ip })).status).toBe(404);
  });

  it("the social sign-in path has the sign-in rate limit (6th in a minute from one IP: 429)", async () => {
    const ip = freshIp();
    const statuses: number[] = [];
    for (let i = 0; i < 6; i++) statuses.push((await raw(h.auth, "POST", "/sign-in/social", { body: startBody(), ip })).status);
    expect(statuses).toEqual([200, 200, 200, 200, 200, 429]);
  });

  it("without GOOGLE_CLIENT_ID/SECRET both Google paths answer 404", async () => {
    expect((await raw(off.auth, "POST", "/sign-in/social", { body: startBody(), ip: freshIp() })).status).toBe(404);
    expect((await raw(off.auth, "GET", "/callback/google?code=x&state=y", { ip: freshIp() })).status).toBe(404);
  });
});

describe("Remember me", () => {
  const maxAge = (c: string | null) => (c ? Number(/max-age=(\d+)/i.exec(c)?.[1] ?? NaN) : NaN);
  async function sessionExpiresInS(pair: string | null) {
    const token = decodeURIComponent(pair!.split("=")[1]!).split(".")[0];
    const { rows } = await h.ownerPool.query("SELECT extract(epoch FROM expires_at - now())::int AS s FROM gtm.auth_session WHERE token = $1", [token]);
    return rows[0].s as number;
  }

  it("email sign-in: ticked → 30-day cookie and session; unticked → browser-session cookie, 1-day session", async () => {
    const { email, password } = await registeredApprovedUser(h, "rm-email");
    const on = await raw(h.auth, "POST", "/sign-in/email", { body: { email, password, rememberMe: true }, ip: freshIp() });
    const onCookie = on.setCookies.find((c) => c.startsWith("better-auth.session_token="))!;
    expect(maxAge(onCookie)).toBe(SESSION_EXPIRES_IN_S);
    expect(SESSION_EXPIRES_IN_S).toBe(30 * 24 * 60 * 60);
    expect(await sessionExpiresInS(onCookie.split(";")[0]!)).toBeGreaterThan(SESSION_EXPIRES_IN_S - 60);

    const offRes = await raw(h.auth, "POST", "/sign-in/email", { body: { email, password, rememberMe: false }, ip: freshIp() });
    const offCookie = offRes.setCookies.find((c) => c.startsWith("better-auth.session_token="))!;
    expect(offCookie).not.toMatch(/max-age|expires/i);
    expect(offRes.setCookies.some((c) => c.startsWith("better-auth.dont_remember="))).toBe(true);
    const s = await sessionExpiresInS(offCookie.split(";")[0]!);
    expect(s).toBeLessThanOrEqual(24 * 60 * 60);
    expect(s).toBeGreaterThan(24 * 60 * 60 - 60);
  });

  it("Google sign-in: ticked (or not sent) → 30-day cookie; unticked → browser-session cookie and a 1-day session", async () => {
    const { email } = await registeredApprovedUser(h, "rm-google");
    const p = profile(email);
    for (const choice of [true, undefined]) {
      const res = await googleSignIn(p, choice);
      expect(maxAge(res.session), String(choice)).toBe(SESSION_EXPIRES_IN_S);
      expect(await sessionExpiresInS(res.sessionPair)).toBeGreaterThan(SESSION_EXPIRES_IN_S - 60);
    }
    const res = await googleSignIn(p, false);
    // The choice rides the round trip in Better Auth's signed, httpOnly, browser-session dont_remember cookie.
    const carrier = res.start.setCookies.find((c) => c.startsWith("better-auth.dont_remember="))!;
    expect(carrier).toMatch(/httponly/i);
    expect(carrier).not.toMatch(/max-age|expires/i);
    expect(res.session).not.toMatch(/max-age|expires/i);
    const s = await sessionExpiresInS(res.sessionPair);
    expect(s).toBeLessThanOrEqual(24 * 60 * 60);
    expect(s).toBeGreaterThan(24 * 60 * 60 - 60);
  });

  it("a forged dont_remember value is ignored (it must carry Better Auth's signature)", async () => {
    const { email } = await registeredApprovedUser(h, "rm-forged");
    const ip = freshIp();
    const start = await raw(h.auth, "POST", "/sign-in/social", { body: startBody(true), ip });
    const url = new URL(String(start.body?.url));
    tokenProfile = profile(email);
    const cb = await raw(h.auth, "GET", `/callback/google?code=c&state=${encodeURIComponent(url.searchParams.get("state")!)}`, {
      ip,
      cookies: [...jar(start.setCookies), "better-auth.dont_remember=true.forged"],
    });
    const session = cb.setCookies.find((c) => c.startsWith("better-auth.session_token=") && !/max-age=0/i.test(c));
    expect(maxAge(session ?? null)).toBe(SESSION_EXPIRES_IN_S);
  });
});
