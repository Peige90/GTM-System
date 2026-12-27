import { describe, expect, it } from "vitest";
import { decideAccess, decisionStatus, type SessionUser } from "@/server/auth/access";
import { MAX_SESSION_AGE_MS } from "@/server/auth/policy";

const now = new Date("2026-01-01T00:00:00Z");
const user = (over: Partial<SessionUser> = {}): SessionUser => ({
  id: "u1",
  name: "Test",
  email: "t@example.test",
  role: "viewer",
  status: "approved",
  banned: false,
  mustChangePassword: false,
  tempPasswordExpiresAt: null,
  ...over,
});

describe("decideAccess", () => {
  it("no session is unauthenticated (401)", () => {
    const d = decideAccess(null, {}, now);
    expect(d).toEqual({ kind: "unauthenticated" });
    expect(decisionStatus(d as never)).toBe(401);
  });

  it("approved viewer passes requireUser, fails requireAdmin with 403", () => {
    expect(decideAccess(user(), {}, now)).toEqual({ kind: "ok", role: "viewer" });
    const d = decideAccess(user(), { admin: true }, now);
    expect(d).toEqual({ kind: "forbidden" });
    expect(decisionStatus(d as never)).toBe(403);
  });

  it("approved admin passes requireAdmin", () => {
    expect(decideAccess(user({ role: "admin" }), { admin: true }, now)).toEqual({ kind: "ok", role: "admin" });
  });

  it.each([
    ["pending", { status: "pending", banned: true }],
    ["disabled", { status: "disabled", banned: true }],
    ["banned", { banned: true }],
    ["unknown role", { role: "superuser" }],
    ["expired temp password", { mustChangePassword: true, tempPasswordExpiresAt: now }],
  ] as const)("%s session is revoked (401)", (_label, over) => {
    const d = decideAccess(user(over), {}, now);
    expect(d).toEqual({ kind: "revoke" });
    expect(decisionStatus(d as never)).toBe(401);
  });

  it("must_change_password blocks everything except the password change (403)", () => {
    const u = user({ mustChangePassword: true, tempPasswordExpiresAt: new Date(now.getTime() + 1000) });
    const d = decideAccess(u, {}, now);
    expect(d).toEqual({ kind: "must_change_password" });
    expect(decisionStatus(d as never)).toBe(403);
    expect(decideAccess(u, { allowPasswordChange: true }, now)).toEqual({ kind: "ok", role: "viewer" });
  });
});

describe("absolute session lifetime (security review 27/12)", () => {
  const day = 24 * 60 * 60 * 1000;
  it("a session created more than 90 days ago is refused (401), even for an admin; 90 days exactly passes", () => {
    const old = { id: "s1", createdAt: new Date(now.getTime() - MAX_SESSION_AGE_MS - 1) };
    const d = decideAccess(user({ role: "admin" }), { admin: true }, now, old);
    expect(d).toEqual({ kind: "session_too_old" });
    expect(decisionStatus(d as never)).toBe(401);
    expect(decideAccess(user(), {}, now, { id: "s1", createdAt: new Date(now.getTime() - MAX_SESSION_AGE_MS) })).toEqual({ kind: "ok", role: "viewer" });
    expect(decideAccess(user(), {}, now, { id: "s1", createdAt: new Date(now.getTime() - 89 * day).toISOString() })).toEqual({ kind: "ok", role: "viewer" });
    expect(MAX_SESSION_AGE_MS).toBe(90 * day);
  });

  it("an unreadable creation time fails closed", () => {
    expect(decideAccess(user(), {}, now, { id: "s1", createdAt: "not a date" })).toEqual({ kind: "session_too_old" });
  });
});
