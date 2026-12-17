// check-db's production-only probes (setup plan §3.2 phase 7): the cron route
// answers 401/401/200, and the HMAC canary row exists. Both are read-only
// from the database's point of view (the 200 call runs the normal cleanup).
import { randomBytes } from "node:crypto";
import { hashEmail } from "../../src/server/auth/policy";
import type { CheckResult, Sql } from "./db-checks";

export type Fetch = (url: string, init: { headers: Record<string, string>; signal: AbortSignal }) => Promise<{ status: number }>;

export async function cronChecks(baseUrl: string, secret: string, fetchFn: Fetch = fetch): Promise<CheckResult[]> {
  const url = new URL("/api/cron/daily", baseUrl).toString();
  const call = async (headers: Record<string, string>) => (await fetchFn(url, { headers, signal: AbortSignal.timeout(60_000) })).status;
  const cases: Array<[string, Record<string, string>, number]> = [
    ["cron without Authorization -> 401", {}, 401],
    ["cron with a wrong secret -> 401", { authorization: `Bearer ${randomBytes(24).toString("hex")}` }, 401],
    ["cron with CRON_SECRET -> 200", { authorization: `Bearer ${secret}` }, 200],
  ];
  const results: CheckResult[] = [];
  for (const [name, headers, expected] of cases) {
    const status = await call(headers);
    results.push(status === expected ? { name, ok: true } : { name, ok: false, detail: `got ${status}` });
  }
  return results;
}

/**
 * HMAC canary: after one wrong sign-in with `email` on the website, a row with
 * email_hash = HMAC(Keychain gtm-auth-secret, email) must exist (any scope).
 * Proves Keychain and Vercel hold the same BETTER_AUTH_SECRET. Reads only.
 */
export async function hmacCanaryCheck(sql: Sql, email: string, key: string): Promise<CheckResult> {
  const rows = await sql<{ scope: string }>("SELECT scope FROM gtm.auth_failures WHERE email_hash = $1", [hashEmail(email, key)]);
  const kinds = [...new Set(rows.map((r) => (r.scope.startsWith("ip:") ? "ip" : r.scope)))].sort();
  return rows.length > 0
    ? { name: "HMAC canary: auth_failures row matches the Keychain key", ok: true, detail: `${rows.length} row(s), scopes ${kinds.join("/")}` }
    : {
        name: "HMAC canary: auth_failures row matches the Keychain key",
        ok: false,
        detail: "no row: sign in once with a wrong password for this email first; if you did, Keychain and Vercel BETTER_AUTH_SECRET differ",
      };
}
