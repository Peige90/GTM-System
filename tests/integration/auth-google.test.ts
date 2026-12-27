// Google sign-in and Remember me (user decision 27/12), through the Better Auth
// handler as gtm_app. Google's token endpoint is mocked (no network): the
// callback receives an ID token the test builds for each profile.
import { randomBytes } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applyAccess } from "@/server/auth/apply-access";
import { SESSION_EXPIRES_IN_S } from "@/server/auth/policy";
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

const h = harness({ google: true });
const off = harness();
afterAll(async () => {
  await h.close();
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
async function googleSignIn(p: Profile, rememberMe?: boolean) {
  const ip = freshIp();
  const start = await raw(h.auth, "POST", "/sign-in/social", { body: startBody(rememberMe), ip });
  expect(start.status, JSON.stringify(start.body)).toBe(200);
  const url = new URL(String(start.body?.url));
  expect(url.origin + url.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
  expect(url.searchParams.get("redirect_uri")).toBe(`${BASE_URL}/api/auth/callback/google`);
  expect(url.searchParams.get("scope")?.split(" ").sort()).toEqual(["email", "openid", "profile"]);
  tokenProfile = p;
  const cb = await raw(h.auth, "GET", `/callback/google?code=test-code&state=${encodeURIComponent(url.searchParams.get("state")!)}`, { ip, cookies: jar(start.setCookies) });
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
  it("links to an existing email/password account with the same verified email: same user, role kept, password still works", async () => {
    const { email, password } = await registeredApprovedUser(h, "g-link");
    await h.ownerPool.query("UPDATE gtm.auth_user SET role = 'admin' WHERE email = $1", [email]);
    const before = await userRow(h, email);
    const res = await googleSignIn(profile(email.toUpperCase()));
    expect(res.cb.location).toBe("/");
    const user = await sessionUser(res.sessionPair);
    expect(user?.id).toBe(before!.id);
    expect(await applyAccess(h.appDb, user, { admin: true })).toEqual({ kind: "ok", role: "admin" });
    const { rows } = await h.ownerPool.query("SELECT count(*)::int AS n FROM gtm.auth_user WHERE lower(email) = lower($1)", [email]);
    expect(rows[0].n).toBe(1);
    expect((await accounts(String(before!.id))).map((a) => a.provider_id)).toEqual(["credential", "google"]);
    expect(await userRow(h, email)).toMatchObject({ role: "admin", status: "approved" });
    expect((await audits(String(before!.id))).map((a) => a.action)).toEqual(["link_google"]);
    expect((await signIn(h, email, password)).status).toBe(200);
  });

  it("links the admin made by create-admin (credential row, emailVerified false)", async () => {
    const email = uniqueEmail("g-admin");
    const { rows } = await h.ownerPool.query(
      `INSERT INTO gtm.auth_user (name, email, email_verified, role, status, banned, must_change_password, created_at, updated_at)
       VALUES ('Script Admin', $1, false, 'admin', 'approved', false, false, now(), now()) RETURNING id`,
      [email],
    );
    const id = rows[0].id as string;
    await h.ownerPool.query("INSERT INTO gtm.auth_account (account_id, provider_id, user_id, password, created_at, updated_at) VALUES ($1::text, 'credential', $2::uuid, 'x', now(), now())", [id, id]);
    const res = await googleSignIn(profile(email));
    const user = await sessionUser(res.sessionPair);
    expect(user?.id).toBe(id);
    expect(user?.role).toBe("admin");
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
    expect(await audits(String(row!.id))).toEqual([expect.objectContaining({ action: "link_google", detail: { provider: "google", status: "pending", passwordRemoved: true } })]);
    await approve(h, email);
    expect((await signIn(h, email, password)).status).toBe(401);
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
