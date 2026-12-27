import { randomBytes, randomInt } from "node:crypto";
import { Pool } from "pg";
import { inject } from "vitest";
import { createAuth } from "@/server/auth/config";
import type { Db } from "@/server/db/client";
import { createDb } from "@/server/db/safe-db";

export const BASE_URL = "http://localhost:3000";

let ipCounter = randomInt(0, 2 ** 24 - 1_000_000);
/** A fresh client IP per call site, so IP rate limits only trip where a test wants them to. */
export function freshIp(): string {
  ipCounter++;
  return `10.${(ipCounter >> 16) & 255}.${(ipCounter >> 8) & 255}.${ipCounter & 255}`;
}

export function uniqueEmail(tag: string): string {
  return `${tag}-${randomBytes(4).toString("hex")}@example.test`;
}

export function strongPassword(): string {
  return `Pw-${randomBytes(12).toString("hex")}`;
}

export type Harness = {
  /** Connected as gtm_app, exactly like the app. */
  appPool: Pool;
  appDb: Db;
  /** Connected as the owner, to play the admin service / inspect rows. */
  ownerPool: Pool;
  auth: ReturnType<typeof createAuth>;
  /** The BETTER_AUTH_SECRET of this harness; also the key of the email/IP hashes. */
  secret: string;
  close: () => Promise<void>;
};

/** Fake Google OAuth client for tests (not a real client; the token endpoint is mocked). */
export const TEST_GOOGLE = { clientId: "123456-test.apps.googleusercontent.com", clientSecret: "test-only-not-a-secret" } as const;

export function harness(opts: { google?: boolean; googleAdminSubs?: string[] } = {}): Harness {
  const appPool = new Pool({ connectionString: inject("appUrl"), max: 3 });
  const ownerPool = new Pool({ connectionString: inject("ownerUrl"), max: 2 });
  const appDb = createDb(appPool);
  const secret = randomBytes(32).toString("hex");
  const auth = createAuth(appDb, { baseURL: BASE_URL, secret, google: opts.google ? { ...TEST_GOOGLE, adminSubs: opts.googleAdminSubs ?? [] } : null });
  return {
    appPool,
    appDb,
    ownerPool,
    auth,
    secret,
    close: async () => {
      await appPool.end();
      await ownerPool.end();
    },
  };
}

export type CallResult = { status: number; body: Record<string, unknown> | null; cookie: string | null };

/** Send a request through the Better Auth handler, as /api/auth/[...all] does. */
export async function call(
  auth: Harness["auth"],
  method: "GET" | "POST",
  path: string,
  opts: { body?: unknown; ip?: string; cookie?: string | null; headers?: Record<string, string> } = {},
): Promise<CallResult> {
  const headers = new Headers({ origin: BASE_URL, "x-forwarded-for": opts.ip ?? freshIp(), ...opts.headers });
  if (opts.body !== undefined) headers.set("content-type", "application/json");
  if (opts.cookie) headers.set("cookie", opts.cookie);
  const res = await auth.handler(
    new Request(`${BASE_URL}/api/auth${path}`, {
      method,
      headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    }),
  );
  const text = await res.text();
  let body: Record<string, unknown> | null = null;
  try {
    body = text ? (JSON.parse(text) as Record<string, unknown>) : null;
  } catch {
    body = null;
  }
  const session = res.headers
    .getSetCookie()
    .map((c) => c.split(";")[0]!)
    .find((c) => c.startsWith("better-auth.session_token="));
  return { status: res.status, body, cookie: session ?? null };
}

export async function signUp(h: Harness, email: string, password: string, extra: Record<string, unknown> = {}) {
  return call(h.auth, "POST", "/sign-up/email", { body: { name: "Test User", email, password, ...extra } });
}

export async function signIn(h: Harness, email: string, password: string, ip?: string) {
  return call(h.auth, "POST", "/sign-in/email", { body: { email, password }, ip });
}

/** What services/users.ts (M5) will do for "approve": status approved + unban, one statement. */
export async function approve(h: Harness, email: string) {
  await h.ownerPool.query(
    "UPDATE gtm.auth_user SET status = 'approved', banned = false, ban_reason = NULL WHERE email = $1",
    [email],
  );
}

export async function userRow(h: Harness, email: string) {
  const { rows } = await h.ownerPool.query("SELECT * FROM gtm.auth_user WHERE email = $1", [email]);
  return rows[0] as Record<string, unknown> | undefined;
}

export async function registeredApprovedUser(h: Harness, tag: string) {
  const email = uniqueEmail(tag);
  const password = strongPassword();
  const res = await signUp(h, email, password);
  if (res.status !== 200) throw new Error(`sign-up failed: ${res.status} ${JSON.stringify(res.body)}`);
  await approve(h, email);
  return { email, password };
}
