import { NextResponse, type NextRequest } from "next/server";

// Convenience redirect only, NOT a security layer: every page, action and
// route calls a guard from src/server/auth/guards.ts. This only checks that a
// session cookie is present, to send signed-out browsers to /login early.

const PUBLIC_PAGES = new Set(["/login", "/register", "/pending"]);
const SESSION_COOKIES = ["better-auth.session_token", "__Secure-better-auth.session_token"];

export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  if (PUBLIC_PAGES.has(pathname)) return NextResponse.next();
  const hasCookie = SESSION_COOKIES.some((name) => request.cookies.has(name));
  if (hasCookie) return NextResponse.next();
  return NextResponse.redirect(new URL("/login", request.url));
}

export const config = {
  // Skip API routes (they answer 401 themselves; /api/cron/daily checks CRON_SECRET),
  // Next.js internals and static files.
  matcher: ["/((?!api/|_next/static|_next/image|favicon\\.ico|.*\\.[a-zA-Z0-9]+$).*)"],
};
