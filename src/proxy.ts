import { NextResponse, type NextRequest } from "next/server";

// 1. Convenience redirect only, NOT a security layer: every page, action and
//    route calls a guard from src/server/auth/guards.ts. This only checks that a
//    session cookie is present, to send signed-out browsers to /login early.
// 2. A nonce-based Content Security Policy on every page response (G4 security
//    S5, Next.js 16 guide "Content Security Policy" → "Adding a nonce with
//    Proxy"): a fresh nonce per request, set on the request (Next.js reads it
//    from the request's CSP header and puts it on its own scripts) and on the
//    response. `'strict-dynamic'` lets those scripts load the app's chunks; no
//    other script runs. Style attributes React renders on the server
//    (`style="width:…"`) need `style-src-attr 'unsafe-inline'`; <style> and
//    stylesheets need the nonce or 'self'. API routes keep the baseline policy
//    of next.config.ts.

const PUBLIC_PAGES = new Set(["/login", "/register", "/pending"]);
const SESSION_COOKIES = ["better-auth.session_token", "__Secure-better-auth.session_token"];

/** The page CSP for one nonce. `dev` adds 'unsafe-eval' (React's dev tooling only); `https` adds upgrade-insecure-requests. */
export function contentSecurityPolicy(nonce: string, opts: { dev: boolean; https: boolean }): string {
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${opts.dev ? " 'unsafe-eval'" : ""}`,
    `style-src 'self' 'nonce-${nonce}'`,
    "style-src-attr 'unsafe-inline'",
    "img-src 'self' blob: data:",
    "font-src 'self'",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    ...(opts.https ? ["upgrade-insecure-requests"] : []),
  ].join("; ");
}

export function proxy(request: NextRequest) {
  const nonce = Buffer.from(crypto.randomUUID()).toString("base64");
  const csp = contentSecurityPolicy(nonce, { dev: process.env.NODE_ENV === "development", https: request.nextUrl.protocol === "https:" });
  const { pathname } = request.nextUrl;
  const hasCookie = SESSION_COOKIES.some((name) => request.cookies.has(name));
  if (!PUBLIC_PAGES.has(pathname) && !hasCookie) {
    const res = NextResponse.redirect(new URL("/login", request.url));
    res.headers.set("Content-Security-Policy", csp);
    return res;
  }
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set("x-nonce", nonce);
  requestHeaders.set("Content-Security-Policy", csp);
  const res = NextResponse.next({ request: { headers: requestHeaders } });
  res.headers.set("Content-Security-Policy", csp);
  return res;
}

export const config = {
  // Skip API routes (they answer 401 themselves; /api/cron/daily checks CRON_SECRET),
  // Next.js internals (/_next/: static chunks, images, dev HMR) and the one static file the app serves (src/app/favicon.ico;
  // there is no public/ folder). Any other path — dotted ones included, e.g.
  // /accounts/x.json — gets the redirect check and the CSP (G4 security re-review).
  matcher: ["/((?!api/|_next/|favicon\\.ico$).*)"],
};
