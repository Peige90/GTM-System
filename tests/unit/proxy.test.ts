import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";
import { config, proxy } from "@/proxy";

// Next compiles `matcher` with path-to-regexp; this pattern is a plain regex group, so it can be checked directly.
const matcher = new RegExp(`^${config.matcher[0]}$`);

describe("proxy (cookie-presence redirect, not a security layer)", () => {
  it("does not run on API routes, including /api/cron/daily", () => {
    expect(matcher.test("/api/cron/daily")).toBe(false);
    expect(matcher.test("/api/auth/sign-in/email")).toBe(false);
    expect(matcher.test("/_next/static/chunk.js")).toBe(false);
    expect(matcher.test("/")).toBe(true);
    expect(matcher.test("/account/password")).toBe(true);
  });

  it("redirects to /login without a session cookie and passes public pages", () => {
    const res = proxy(new NextRequest("http://localhost:3000/account/password"));
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toBe("http://localhost:3000/login");
    expect(proxy(new NextRequest("http://localhost:3000/login")).headers.get("location")).toBeNull();
  });

  it("lets a request with a session cookie through (pages still run guards)", () => {
    const req = new NextRequest("http://localhost:3000/", { headers: { cookie: "better-auth.session_token=x" } });
    expect(proxy(req).headers.get("location")).toBeNull();
  });
});
