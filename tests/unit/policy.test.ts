import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  BASE_LOCK_MS,
  FAILURE_LIMIT,
  FAILURE_WINDOW_MS,
  GLOBAL_FAILURE_LIMIT,
  MAX_ADMIN_LOCK_MS,
  MAX_LOCK_MS,
  accessProblem,
  hashEmail,
  hashIp,
  isLocked,
  lockDurationMs,
  mayLinkGoogleToAdmin,
  nextFailureState,
  parseGoogleAdminSubs,
  readGoogleEnv,
  type FailureState,
} from "@/server/auth/policy";

const t0 = new Date("2026-01-01T00:00:00Z");
const at = (ms: number) => new Date(t0.getTime() + ms);

function failTimes(n: number, start: FailureState | null, now: Date, isAdmin = false, limit?: number) {
  let s = start;
  for (let i = 0; i < n; i++) s = nextFailureState(s, now, isAdmin, limit);
  return s as FailureState;
}

describe("per-email lockout", () => {
  it("does not lock before the 10th failure", () => {
    const s = failTimes(FAILURE_LIMIT - 1, null, t0);
    expect(s.count).toBe(9);
    expect(isLocked(s, t0)).toBe(false);
  });

  it("locks for 15 minutes on the 10th failure inside 15 minutes", () => {
    const s = failTimes(FAILURE_LIMIT, null, t0);
    expect(s.lockedUntil).toEqual(at(15 * 60 * 1000));
    expect(s.lockLevel).toBe(1);
    expect(isLocked(s, at(15 * 60 * 1000 - 1))).toBe(true);
    expect(isLocked(s, at(15 * 60 * 1000))).toBe(false);
  });

  it("restarts the count when the window has passed", () => {
    const s9 = failTimes(9, null, t0);
    const next = nextFailureState(s9, at(FAILURE_WINDOW_MS), false);
    expect(next.count).toBe(1);
    expect(next.lockedUntil).toBeNull();
  });

  it("doubles each later lock and caps at 24 hours", () => {
    expect(lockDurationMs(0, false)).toBe(BASE_LOCK_MS);
    expect(lockDurationMs(1, false)).toBe(2 * BASE_LOCK_MS);
    expect(lockDurationMs(2, false)).toBe(4 * BASE_LOCK_MS);
    expect(lockDurationMs(6, false)).toBe(64 * BASE_LOCK_MS);
    expect(lockDurationMs(7, false)).toBe(MAX_LOCK_MS);
    expect(lockDurationMs(1000, false)).toBe(MAX_LOCK_MS);
    const first = failTimes(FAILURE_LIMIT, null, t0);
    const afterLock = at(16 * 60 * 1000);
    const second = failTimes(FAILURE_LIMIT, first, afterLock);
    expect(second.lockLevel).toBe(2);
    expect(second.lockedUntil!.getTime() - afterLock.getTime()).toBe(30 * 60 * 1000);
  });

  it("caps admin locks at 1 hour", () => {
    expect(lockDurationMs(10, true)).toBe(MAX_ADMIN_LOCK_MS);
    expect(lockDurationMs(1, true)).toBe(2 * BASE_LOCK_MS);
  });
});

describe("hashEmail / hashIp (HMAC keyed with BETTER_AUTH_SECRET)", () => {
  const key = "k".repeat(32);
  it("normalizes case and whitespace and never returns the email", () => {
    const h = hashEmail(" Someone@Example.test ", key);
    expect(h).toBe(hashEmail("someone@example.test", key));
    expect(h).toMatch(/^[0-9a-f]{64}$/);
    expect(h).not.toContain("example");
  });
  it("depends on the key, so a plain SHA-256 dictionary does not match", () => {
    expect(hashEmail("a@example.test", key)).not.toBe(hashEmail("a@example.test", "j".repeat(32)));
    expect(hashEmail("a@example.test", key)).not.toBe(createHash("sha256").update("a@example.test").digest("hex"));
    expect(hashIp("10.0.0.1", key)).not.toBe(hashEmail("10.0.0.1", key));
  });
  it("fails closed without a key", () => {
    expect(() => hashEmail("a@example.test", "")).toThrow(/BETTER_AUTH_SECRET/);
    expect(() => hashIp("10.0.0.1", "short")).toThrow(/BETTER_AUTH_SECRET/);
  });
});

describe("global threshold", () => {
  it("the same counter rule locks at the global limit", () => {
    const s49 = failTimes(GLOBAL_FAILURE_LIMIT - 1, null, t0, false, GLOBAL_FAILURE_LIMIT);
    expect(isLocked(s49, t0)).toBe(false);
    const s50 = nextFailureState(s49, t0, false, GLOBAL_FAILURE_LIMIT);
    expect(s50.lockedUntil).toEqual(at(15 * 60 * 1000));
    expect(lockDurationMs(9, true)).toBe(MAX_ADMIN_LOCK_MS);
  });
});

describe("accessProblem", () => {
  const base = { status: "approved", banned: false, mustChangePassword: false, tempPasswordExpiresAt: null };
  it("accepts an approved, unbanned user", () => expect(accessProblem(base, t0)).toBeNull());
  it("rejects pending, disabled and banned users", () => {
    expect(accessProblem({ ...base, status: "pending", banned: true }, t0)).toBe("not_active");
    expect(accessProblem({ ...base, status: "disabled", banned: true }, t0)).toBe("not_active");
    expect(accessProblem({ ...base, banned: true }, t0)).toBe("not_active");
  });
  it("rejects an expired temporary password only", () => {
    const temp = { ...base, mustChangePassword: true };
    expect(accessProblem({ ...temp, tempPasswordExpiresAt: at(1) }, t0)).toBeNull();
    expect(accessProblem({ ...temp, tempPasswordExpiresAt: t0 }, t0)).toBe("temp_password_expired");
  });
});

describe("Google env and admin linking (security review 27/12)", () => {
  it("Google is on only with both variables; GOOGLE_ADMIN_SUBS keeps digit ids only", () => {
    expect(readGoogleEnv({ GOOGLE_CLIENT_ID: "x" })).toBeNull();
    expect(readGoogleEnv({ GOOGLE_CLIENT_ID: " a ", GOOGLE_CLIENT_SECRET: "b", GOOGLE_ADMIN_SUBS: "123456789, x@y.z,987654321" })).toEqual({
      clientId: "a",
      clientSecret: "b",
      adminSubs: ["123456789", "987654321"],
    });
    expect(parseGoogleAdminSubs(undefined)).toEqual([]);
  });

  it("an admin is linked for a @gmail.com email, or for a listed sub", () => {
    expect(mayLinkGoogleToAdmin("Boss@Gmail.com", "1")).toBe(true);
    expect(mayLinkGoogleToAdmin("boss@workspace.example", "123456789")).toBe(false);
    expect(mayLinkGoogleToAdmin("boss@workspace.example", "123456789", ["123456789"])).toBe(true);
    expect(mayLinkGoogleToAdmin("boss@gmail.com.evil.test", "1")).toBe(false);
  });
});
