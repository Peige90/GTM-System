// §3.5 brute-force and spam controls: per-email lock, per-IP rate limit in the
// database, pending-account cap; temporary passwords and password change.
import { randomBytes } from "node:crypto";
import { afterAll, describe, expect, it, vi } from "vitest";
import { applyAccess } from "@/server/auth/apply-access";
import { changeOwnPassword } from "@/server/auth/change-password";
import { ipScope } from "@/server/auth/failures";
import {
  FAILURE_LIMIT,
  GLOBAL_FAILURE_LIMIT,
  MAX_PENDING_ACCOUNTS,
  MESSAGES,
  PWCHANGE_FAILURE_LIMIT,
  SIGN_IN_RATE,
  SIGN_UP_RATE,
  hashEmail,
} from "@/server/auth/policy";
import {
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

const h = harness();
afterAll(() => h.close());

async function failureRows(email: string) {
  const { rows } = await h.ownerPool.query("SELECT * FROM gtm.auth_failures WHERE email_hash = $1", [
    hashEmail(email, h.secret),
  ]);
  return rows as { scope: string; count: number; locked_until: Date | null; lock_level: number }[];
}
const ipRow = async (email: string, ip: string) =>
  (await failureRows(email)).find((r) => r.scope === ipScope(ip, h.secret));
const globalRow = async (email: string) => (await failureRows(email)).find((r) => r.scope === "global");
const msLeft = (d: Date | null | undefined) => new Date(d!).getTime() - Date.now();

describe("per-(email, IP) lock", () => {
  it("10 failures from one IP lock that email from that IP for 15 minutes, even with the right password", async () => {
    const { email, password } = await registeredApprovedUser(h, "lock");
    const ipA = freshIp();
    for (let i = 0; i < FAILURE_LIMIT; i++) {
      // 10 attempts from one IP exceed the 5/min IP rate limit; clear its rows so the email lock is what we test.
      await h.ownerPool.query("DELETE FROM gtm.auth_rate_limit WHERE key LIKE $1", [`${ipA}|%`]);
      expect((await signIn(h, email, strongPassword(), ipA)).status, `attempt ${i + 1}`).toBe(401);
    }
    const row = await ipRow(email, ipA);
    expect(row?.lock_level).toBe(1);
    expect(msLeft(row?.locked_until)).toBeGreaterThan(14 * 60 * 1000);
    expect(msLeft(row?.locked_until)).toBeLessThanOrEqual(15 * 60 * 1000);
    expect((await globalRow(email))?.locked_until ?? null).toBeNull();

    await h.ownerPool.query("DELETE FROM gtm.auth_rate_limit WHERE key LIKE $1", [`${ipA}|%`]);
    const locked = await signIn(h, email, password, ipA);
    expect(locked.status).toBe(429);
    expect(locked.body?.code).toBe("TEMPORARILY_LOCKED");
    expect(locked.body?.message).toBe(MESSAGES.temporarilyLocked);
    expect(locked.cookie).toBeNull();

    // The same email from another IP is not blocked below the global threshold.
    const fromB = await signIn(h, email, password, freshIp());
    expect(fromB.status).toBe(200);
  });

  it("stores only keyed hashes (no email, no IP)", async () => {
    const email = uniqueEmail("hashonly");
    const ip = freshIp();
    await signIn(h, email, strongPassword(), ip);
    const rows = await failureRows(email);
    expect(rows.map((r) => r.scope).sort()).toEqual(["global", ipScope(ip, h.secret)].sort());
    const all = JSON.stringify((await h.ownerPool.query("SELECT email_hash, scope FROM gtm.auth_failures")).rows);
    expect(all).not.toContain("@");
    expect(all).not.toContain(ip);
  });

  it("a successful sign-in clears this IP's counter and the global one", async () => {
    const { email, password } = await registeredApprovedUser(h, "clear");
    const ip = freshIp();
    await signIn(h, email, strongPassword(), ip);
    expect((await ipRow(email, ip))?.count).toBe(1);
    expect((await signIn(h, email, password, ip)).status).toBe(200);
    expect(await failureRows(email)).toEqual([]);
  });

  it("an admin per-IP lock is capped at 1 hour", async () => {
    const { email } = await registeredApprovedUser(h, "adminlock");
    await h.ownerPool.query("UPDATE gtm.auth_user SET role = 'admin' WHERE email = $1", [email]);
    const ip = freshIp();
    await h.ownerPool.query(
      "INSERT INTO gtm.auth_failures (email_hash, scope, count, first_at, locked_until, lock_level) VALUES ($1, $2, 9, now(), NULL, 8)",
      [hashEmail(email, h.secret), ipScope(ip, h.secret)],
    );
    expect((await signIn(h, email, strongPassword(), ip)).status).toBe(401);
    const left = msLeft((await ipRow(email, ip))?.locked_until);
    expect(left).toBeGreaterThan(59 * 60 * 1000);
    expect(left).toBeLessThanOrEqual(60 * 60 * 1000);
  });
});

describe("global per-email lock", () => {
  it(`${GLOBAL_FAILURE_LIMIT} failures across many IPs lock the email from every IP`, async () => {
    const { email, password } = await registeredApprovedUser(h, "global");
    // 49 earlier failures from elsewhere, then one more from a new IP.
    await h.ownerPool.query(
      "INSERT INTO gtm.auth_failures (email_hash, scope, count, first_at) VALUES ($1, 'global', $2, now())",
      [hashEmail(email, h.secret), GLOBAL_FAILURE_LIMIT - 1],
    );
    expect((await signIn(h, email, strongPassword(), freshIp())).status).toBe(401);
    const row = await globalRow(email);
    expect(row?.lock_level).toBe(1);
    expect(msLeft(row?.locked_until)).toBeGreaterThan(14 * 60 * 1000);
    expect(msLeft(row?.locked_until)).toBeLessThanOrEqual(15 * 60 * 1000);
    const elsewhere = await signIn(h, email, password, freshIp());
    expect(elsewhere.status).toBe(429);
    expect(elsewhere.body?.code).toBe("TEMPORARILY_LOCKED");
  });

  it("49 failures spread over IPs do not lock", async () => {
    const { email, password } = await registeredApprovedUser(h, "global49");
    await h.ownerPool.query(
      "INSERT INTO gtm.auth_failures (email_hash, scope, count, first_at) VALUES ($1, 'global', $2, now())",
      [hashEmail(email, h.secret), GLOBAL_FAILURE_LIMIT - 2],
    );
    expect((await signIn(h, email, strongPassword(), freshIp())).status).toBe(401);
    expect((await globalRow(email))?.locked_until ?? null).toBeNull();
    expect((await signIn(h, email, password, freshIp())).status).toBe(200);
  });

  it("an admin global lock is capped at 1 hour", async () => {
    const { email } = await registeredApprovedUser(h, "adminglobal");
    await h.ownerPool.query("UPDATE gtm.auth_user SET role = 'admin' WHERE email = $1", [email]);
    await h.ownerPool.query(
      "INSERT INTO gtm.auth_failures (email_hash, scope, count, first_at, lock_level) VALUES ($1, 'global', $2, now(), 8)",
      [hashEmail(email, h.secret), GLOBAL_FAILURE_LIMIT - 1],
    );
    await signIn(h, email, strongPassword(), freshIp());
    const left = msLeft((await globalRow(email))?.locked_until);
    expect(left).toBeGreaterThan(59 * 60 * 1000);
    expect(left).toBeLessThanOrEqual(60 * 60 * 1000);
  });

  it("a trusted IP (signed in within 30 days) is exempt from a running global lock; others are refused", async () => {
    const { email, password } = await registeredApprovedUser(h, "trusted");
    const home = freshIp();
    expect((await signIn(h, email, password, home)).status).toBe(200); // trusts `home`

    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      await h.ownerPool.query(
        "INSERT INTO gtm.auth_failures (email_hash, scope, count, first_at) VALUES ($1, 'global', $2, now())",
        [hashEmail(email, h.secret), GLOBAL_FAILURE_LIMIT - 1],
      );
      expect((await signIn(h, email, strongPassword(), freshIp())).status).toBe(401);
      const logged = warn.mock.calls.map((c) => String(c[0]));
      expect(logged.some((l) => l.includes('"event":"auth_global_lock"') && l.includes(hashEmail(email, h.secret)))).toBe(
        true,
      );
      expect(logged.join("\n")).not.toContain(email);
    } finally {
      warn.mockRestore();
    }
    expect(msLeft((await globalRow(email))?.locked_until)).toBeGreaterThan(14 * 60 * 1000);

    const unknown = await signIn(h, email, password, freshIp());
    expect(unknown.status).toBe(429);
    expect(unknown.body?.code).toBe("TEMPORARILY_LOCKED");

    // The trusted bucket still gets the normal checks: wrong password is a plain 401, right one signs in.
    expect((await signIn(h, email, strongPassword(), home)).status).toBe(401);
    expect((await signIn(h, email, password, home)).status).toBe(200);
    // ...and that success does not lift the global lock for everyone else.
    expect((await signIn(h, email, password, freshIp())).status).toBe(429);

    // Trust lasts 30 days.
    await h.ownerPool.query(
      "UPDATE gtm.auth_trusted_ips SET last_success_at = now() - interval '31 days' WHERE email_hash = $1",
      [hashEmail(email, h.secret)],
    );
    const expired = await signIn(h, email, password, home);
    expect(expired.status).toBe(429);
    expect(expired.body?.code).toBe("TEMPORARILY_LOCKED");
  });

  it("the per-IP lock still applies to a trusted IP", async () => {
    const { email, password } = await registeredApprovedUser(h, "trustedip");
    const home = freshIp();
    expect((await signIn(h, email, password, home)).status).toBe(200);
    await h.ownerPool.query(
      "INSERT INTO gtm.auth_failures (email_hash, scope, count, first_at, locked_until, lock_level) VALUES ($1, $2, 0, now(), now() + interval '15 minutes', 1)",
      [hashEmail(email, h.secret), ipScope(home, h.secret)],
    );
    expect((await signIn(h, email, password, home)).status).toBe(429);
  });

  it("x-vercel-forwarded-for takes precedence over x-forwarded-for", async () => {
    const email = uniqueEmail("vercelip");
    const vercelIp = freshIp();
    await call(h.auth, "POST", "/sign-in/email", {
      ip: freshIp(),
      headers: { "x-vercel-forwarded-for": vercelIp },
      body: { email, password: strongPassword() },
    });
    expect((await ipRow(email, vercelIp))?.count).toBe(1);
  });
});

describe("per-IP rate limit stored in the database", () => {
  it(`sign-in: ${SIGN_IN_RATE.max} per minute per IP, then 429 (distinct from the email lock)`, async () => {
    const ip = freshIp();
    for (let i = 0; i < SIGN_IN_RATE.max; i++) {
      expect((await signIn(h, uniqueEmail("rl"), strongPassword(), ip)).status).toBe(401);
    }
    const blocked = await signIn(h, uniqueEmail("rl"), strongPassword(), ip);
    expect(blocked.status).toBe(429);
    expect(blocked.body?.code).not.toBe("TEMPORARILY_LOCKED");
    const { rows } = await h.ownerPool.query("SELECT key, count FROM gtm.auth_rate_limit WHERE key LIKE $1", [`%${ip}%`]);
    expect(rows.length).toBeGreaterThan(0);
  });

  it(`sign-up: ${SIGN_UP_RATE.max} per 10 minutes per IP`, async () => {
    const ip = freshIp();
    const register = () =>
      call(h.auth, "POST", "/sign-up/email", {
        ip,
        body: { name: "Rate", email: uniqueEmail("rlup"), password: strongPassword() },
      });
    for (let i = 0; i < SIGN_UP_RATE.max; i++) expect((await register()).status).toBe(200);
    expect((await register()).status).toBe(429);
  });
});

describe("pending-account cap", () => {
  const fillerTag = `filler-${randomBytes(3).toString("hex")}`;
  afterAll(async () => {
    await h.ownerPool.query("DELETE FROM gtm.auth_user WHERE email LIKE $1", [`${fillerTag}%`]);
  });

  it(`registration pauses at ${MAX_PENDING_ACCOUNTS} pending accounts`, async () => {
    const { rows } = await h.ownerPool.query("SELECT count(*)::int AS n FROM gtm.auth_user WHERE status = 'pending'");
    const missing = Math.max(0, MAX_PENDING_ACCOUNTS - rows[0].n);
    for (let i = 0; i < missing; i++) {
      await h.ownerPool.query("INSERT INTO gtm.auth_user (name, email) VALUES ('Filler', $1)", [
        `${fillerTag}-${i}@example.test`,
      ]);
    }
    const email = uniqueEmail("capped");
    const res = await signUp(h, email, strongPassword());
    expect(res.status).toBe(403);
    expect(res.body?.code).toBe("REGISTRATION_PAUSED");
    expect(res.body?.message).toBe(MESSAGES.registrationPaused);
    expect(await userRow(h, email)).toBeUndefined();
  });
});

describe("temporary password and password change", () => {
  async function setTempPassword(email: string, expiresInMs: number) {
    await h.ownerPool.query(
      "UPDATE gtm.auth_user SET must_change_password = true, temp_password_expires_at = now() + ($2 || ' milliseconds')::interval WHERE email = $1",
      [email, String(expiresInMs)],
    );
  }
  async function sessionOf(cookie: string | null) {
    return (await call(h.auth, "GET", "/get-session", { cookie })).body as {
      session: { id: string };
      user: Parameters<typeof applyAccess>[1];
    } | null;
  }
  async function credentialHash(email: string) {
    const { rows } = await h.ownerPool.query(
      "SELECT a.password FROM gtm.auth_account a JOIN gtm.auth_user u ON u.id = a.user_id WHERE u.email = $1 AND a.provider_id = 'credential'",
      [email],
    );
    return rows[0].password as string;
  }

  it("an expired temporary password cannot sign in", async () => {
    const { email, password } = await registeredApprovedUser(h, "tempexp");
    await setTempPassword(email, -1000);
    const res = await signIn(h, email, password);
    expect(res.status).toBe(403);
    expect(res.body?.code).toBe("TEMP_PASSWORD_EXPIRED");
  });

  it("must_change_password: only the change is allowed; success clears the flag, revokes other sessions, keeps this one", async () => {
    const { email, password } = await registeredApprovedUser(h, "temp");
    await setTempPassword(email, 60 * 60 * 1000);
    const a = await signIn(h, email, password);
    const b = await signIn(h, email, password);
    const sa = (await sessionOf(a.cookie))!;
    expect(await applyAccess(h.appDb, sa.user, {})).toEqual({ kind: "must_change_password" });
    expect(await applyAccess(h.appDb, sa.user, { allowPasswordChange: true })).toEqual({ kind: "ok", role: "viewer" });

    const newPassword = strongPassword();
    const who = { userId: sa.user!.id, sessionId: sa.session.id };
    expect(await changeOwnPassword(h.appDb, who, password, newPassword, h.secret)).toBe("changed");

    expect(await userRow(h, email)).toMatchObject({ must_change_password: false, temp_password_expires_at: null });
    expect(await sessionOf(b.cookie)).toBeNull();
    const still = (await sessionOf(a.cookie))!;
    expect(await applyAccess(h.appDb, still.user, {})).toEqual({ kind: "ok", role: "viewer" });
    expect((await signIn(h, email, password)).status).toBe(401);
    expect((await signIn(h, email, newPassword)).status).toBe(200);
  });

  it("a wrong current password changes nothing", async () => {
    const { email, password } = await registeredApprovedUser(h, "wrongcur");
    await setTempPassword(email, 60 * 60 * 1000);
    const a = await signIn(h, email, password);
    const b = await signIn(h, email, password);
    const sa = (await sessionOf(a.cookie))!;
    const before = await credentialHash(email);
    const result = await changeOwnPassword(
      h.appDb,
      { userId: sa.user!.id, sessionId: sa.session.id },
      strongPassword(),
      strongPassword(),
      h.secret,
    );
    expect(result).toBe("wrong_password");
    expect(await credentialHash(email)).toBe(before);
    expect(await userRow(h, email)).toMatchObject({ must_change_password: true });
    expect(await sessionOf(b.cookie)).not.toBeNull();
  });

  it("a disabled user's leftover session cannot change the password", async () => {
    const { email, password } = await registeredApprovedUser(h, "disabledcp");
    const a = await signIn(h, email, password);
    const sa = (await sessionOf(a.cookie))!;
    await h.ownerPool.query(
      "UPDATE gtm.auth_user SET status = 'disabled', banned = true, ban_reason = 'disabled' WHERE email = $1",
      [email],
    );
    const before = await credentialHash(email);
    const result = await changeOwnPassword(
      h.appDb,
      { userId: sa.user!.id, sessionId: sa.session.id },
      password,
      strongPassword(),
      h.secret,
    );
    expect(result).toBe("not_allowed");
    expect(await credentialHash(email)).toBe(before);
  });

  it("a session id that is not the caller's is refused", async () => {
    const one = await registeredApprovedUser(h, "cpother1");
    const two = await registeredApprovedUser(h, "cpother2");
    const s1 = (await sessionOf((await signIn(h, one.email, one.password)).cookie))!;
    const s2 = (await sessionOf((await signIn(h, two.email, two.password)).cookie))!;
    expect(
      await changeOwnPassword(
        h.appDb,
        { userId: s1.user!.id, sessionId: s2.session.id },
        one.password,
        strongPassword(),
        h.secret,
      ),
    ).toBe("not_allowed");
  });

  it(`${PWCHANGE_FAILURE_LIMIT} wrong current passwords in 15 minutes lock the change for 15 minutes`, async () => {
    const { email, password } = await registeredApprovedUser(h, "pwlock");
    const sa = (await sessionOf((await signIn(h, email, password)).cookie))!;
    const who = { userId: sa.user!.id, sessionId: sa.session.id };
    const before = await credentialHash(email);
    for (let i = 1; i < PWCHANGE_FAILURE_LIMIT; i++) {
      expect(await changeOwnPassword(h.appDb, who, strongPassword(), strongPassword(), h.secret), `try ${i}`).toBe(
        "wrong_password",
      );
    }
    expect(await changeOwnPassword(h.appDb, who, strongPassword(), strongPassword(), h.secret)).toBe("locked");
    // Locked: even the right current password changes nothing.
    expect(await changeOwnPassword(h.appDb, who, password, strongPassword(), h.secret)).toBe("locked");
    expect(await credentialHash(email)).toBe(before);
    const { rows } = await h.ownerPool.query(
      "SELECT locked_until FROM gtm.auth_failures WHERE email_hash = $1 AND scope = 'pwchange'",
      [hashEmail(email, h.secret)],
    );
    const left = msLeft(rows[0].locked_until);
    expect(left).toBeGreaterThan(14 * 60 * 1000);
    expect(left).toBeLessThanOrEqual(15 * 60 * 1000);

    // After the lock ends, the right password works and clears the counter.
    await h.ownerPool.query(
      "UPDATE gtm.auth_failures SET locked_until = now() - interval '1 second' WHERE email_hash = $1 AND scope = 'pwchange'",
      [hashEmail(email, h.secret)],
    );
    expect(await changeOwnPassword(h.appDb, who, password, strongPassword(), h.secret)).toBe("changed");
    const after = await h.ownerPool.query("SELECT 1 FROM gtm.auth_failures WHERE email_hash = $1 AND scope = 'pwchange'", [
      hashEmail(email, h.secret),
    ]);
    expect(after.rowCount).toBe(0);
  });

  it("a successful change clears earlier wrong current passwords", async () => {
    const { email, password } = await registeredApprovedUser(h, "pwclear");
    const sa = (await sessionOf((await signIn(h, email, password)).cookie))!;
    const who = { userId: sa.user!.id, sessionId: sa.session.id };
    expect(await changeOwnPassword(h.appDb, who, strongPassword(), strongPassword(), h.secret)).toBe("wrong_password");
    expect(await changeOwnPassword(h.appDb, who, strongPassword(), strongPassword(), h.secret)).toBe("wrong_password");
    expect(await changeOwnPassword(h.appDb, who, password, strongPassword(), h.secret)).toBe("changed");
    const rows = await h.ownerPool.query("SELECT 1 FROM gtm.auth_failures WHERE email_hash = $1 AND scope = 'pwchange'", [
      hashEmail(email, h.secret),
    ]);
    expect(rows.rowCount).toBe(0);
  });

  it("rejects passwords shorter than 12 or longer than 128 characters", async () => {
    expect((await signUp(h, uniqueEmail("short"), "Short-pw-11")).status).toBe(400);
    expect((await signUp(h, uniqueEmail("long"), "x".repeat(129))).status).toBe(400);
  });
});
