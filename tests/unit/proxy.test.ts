import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";
import { config, proxy } from "@/proxy";

// Next compiles `matcher` with path-to-regexp; this pattern is a plain regex group, so it can be checked directly.
const matcher = new RegExp(`^${config.matcher[0]}$`);

describe("proxy (cookie-presence redirect, not a security layer)", () => {
  it("does not run on API routes, including /api/cron/daily and /api/backup/access", () => {
    expect(matcher.test("/api/cron/daily")).toBe(false);
    expect(matcher.test("/api/backup/access")).toBe(false);
    expect(matcher.test("/api/auth/sign-in/email")).toBe(false);
    expect(matcher.test("/_next/static/chunk.js")).toBe(false);
    expect(matcher.test("/")).toBe(true);
    expect(matcher.test("/account/password")).toBe(true);
    expect(matcher.test("/favicon.ico")).toBe(false);
  });

  it("a page path with a dot still gets the proxy (redirect and CSP): only real static paths are skipped", () => {
    for (const p of ["/accounts/x.json", "/accounts/a.b", "/import/x.csv", "/favicon.ico.html"]) expect(matcher.test(p), p).toBe(true);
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

describe("Content Security Policy (G4 security S5)", () => {
  const cspOf = (res: Response) => res.headers.get("content-security-policy") ?? "";
  it("every page response carries a nonce policy, a new nonce each time; the request carries the same one for Next.js", () => {
    const req = new NextRequest("http://localhost:3000/", { headers: { cookie: "better-auth.session_token=x" } });
    const a = proxy(req);
    const b = proxy(req);
    const nonce = /'nonce-([^']+)'/.exec(cspOf(a))?.[1];
    expect(nonce).toBeTruthy();
    expect(cspOf(b)).not.toContain(nonce!);
    expect(a.headers.get("x-middleware-request-content-security-policy")).toBe(cspOf(a));
    expect(a.headers.get("x-middleware-request-x-nonce")).toBe(nonce);
    for (const d of ["default-src 'self'", "'strict-dynamic'", "object-src 'none'", "base-uri 'none'", "frame-ancestors 'none'"]) expect(cspOf(a)).toContain(d);
    expect(cspOf(a)).not.toMatch(/script-src[^;]*'unsafe-(inline|eval)'/);
  });

  it("redirects and public pages carry it too; upgrade-insecure-requests only over https", () => {
    expect(cspOf(proxy(new NextRequest("http://localhost:3000/accounts")))).toContain("'strict-dynamic'");
    expect(cspOf(proxy(new NextRequest("http://localhost:3000/login")))).not.toContain("upgrade-insecure-requests");
    expect(cspOf(proxy(new NextRequest("https://gtm.example/login")))).toContain("upgrade-insecure-requests");
  });
});
