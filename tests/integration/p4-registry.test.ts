// P-4 (PLAN §5) at the entry points, driven by the registry: every Server Action
// listed in ACTIONS is imported from src/server/actions and called through its
// real guard (userAction/adminAction → Better Auth session → applyAccess) as
//   - nobody (no cookie) → 401,
//   - a viewer → 403 on every `admin` action, the guard passed on `user` ones,
//   - a user who must change their password → 403 except `user:password-change`,
//   - an admin → the guard passed (input errors only: the bodies get no valid input).
// The import upload route (ROUTES) gets the same callers. A new action or route
// in the registry is covered without editing this file. Synthetic users only.
import { randomBytes } from "node:crypto";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, inject, it, vi } from "vitest";
import { ACTIONS, ROUTES, type Access } from "@/server/auth/registry";

let requestHeaders = new Headers();
vi.mock("next/headers", () => ({
  headers: async () => requestHeaders,
  cookies: async () => ({ get: () => undefined, getAll: () => [], set: () => undefined, delete: () => undefined, has: () => false }),
}));
vi.mock("next/cache", async (importOriginal) => ({ ...(await importOriginal<object>()), io: async () => undefined }));

const BASE = "http://localhost:3000";
const owner = new Pool({ connectionString: inject("ownerUrl"), max: 2 });
const cookies: Record<"viewer" | "admin" | "mustChange", string> = { viewer: "", admin: "", mustChange: "" };
const emails: string[] = [];

type AuthApi = { handler: (r: Request) => Promise<Response> };
let auth: AuthApi;

async function authCall(path: string, body: unknown): Promise<Response> {
  const ip = `10.77.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`;
  return auth.handler(new Request(`${BASE}/api/auth${path}`, { method: "POST", headers: { origin: BASE, "content-type": "application/json", "x-forwarded-for": ip }, body: JSON.stringify(body) }));
}

async function user(role: "viewer" | "admin", mustChange = false): Promise<string> {
  const email = `p4-${role}-${randomBytes(4).toString("hex")}@example.test`;
  const password = `Pw-${randomBytes(12).toString("hex")}`;
  emails.push(email);
  expect((await authCall("/sign-up/email", { name: "P4 User", email, password })).status).toBe(200);
  await owner.query("UPDATE gtm.auth_user SET status = 'approved', banned = false, ban_reason = NULL, role = $2 WHERE email = $1", [email, role]);
  const res = await authCall("/sign-in/email", { email, password });
  expect(res.status).toBe(200);
  const cookie = res.headers.getSetCookie().map((c) => c.split(";")[0]!).find((c) => c.startsWith("better-auth.session_token="))!;
  if (mustChange) await owner.query("UPDATE gtm.auth_user SET must_change_password = true WHERE email = $1", [email]);
  return cookie;
}

beforeAll(async () => {
  process.env.APP_DATABASE_URL = inject("appUrl");
  process.env.BETTER_AUTH_URL = BASE;
  process.env.BETTER_AUTH_SECRET = randomBytes(32).toString("hex");
  auth = (await import("@/server/auth/auth")).getAuth() as unknown as AuthApi;
  cookies.viewer = await user("viewer");
  cookies.admin = await user("admin");
  cookies.mustChange = await user("admin", true);
});

afterAll(async () => {
  await owner.query("DELETE FROM gtm.auth_user WHERE email = ANY($1)", [emails]);
  await owner.end();
});

type Outcome = { status: number | "passed" };

/** Calls a registered action as `who`; "passed" = the guard let the body run (it then failed on its input, or succeeded). */
async function callAction(id: string, who: keyof typeof cookies | null): Promise<Outcome> {
  const [mod, name] = id.split("#") as [string, string];
  const fn = (await import(`@/server/actions/${mod}.ts`))[name] as (...a: unknown[]) => Promise<{ ok: boolean; status?: number }>;
  expect(typeof fn, id).toBe("function");
  requestHeaders = new Headers({ origin: BASE, "x-forwarded-for": "10.78.0.1", ...(who ? { cookie: cookies[who] } : {}) });
  try {
    const r = await fn(undefined, undefined, undefined);
    return { status: r.ok ? "passed" : r.status === 401 || r.status === 403 ? r.status! : "passed" };
  } catch {
    // The guard never throws in action mode: a throw comes from the body (no valid input given).
    return { status: "passed" };
  }
}

const expected = (access: Access, who: keyof typeof cookies | null): number | "passed" => {
  if (who === null) return 401;
  if (who === "mustChange") return access === "user:password-change" ? "passed" : 403;
  if (who === "viewer") return access === "admin" ? 403 : "passed";
  return "passed";
};

describe("P-4: every registered Server Action, by caller", () => {
  const entries = Object.entries(ACTIONS) as [string, Access][];

  it("the registry has the G4 write actions (sanity: the loop below is not empty)", () => {
    expect(entries.filter(([, a]) => a === "admin").length).toBeGreaterThanOrEqual(30);
  });

  for (const who of [null, "viewer", "mustChange", "admin"] as const) {
    it(`${who ?? "signed out"}: ${who === "viewer" ? "403 on every admin action" : who === null ? "401 everywhere" : who === "mustChange" ? "403 except the password change" : "the guard passes"}`, async () => {
      const dv0 = (await owner.query("SELECT data_version::text AS v FROM gtm.app_meta WHERE id = 1")).rows[0].v;
      const got: Record<string, number | "passed"> = {};
      const want: Record<string, number | "passed"> = {};
      for (const [id, access] of entries) {
        got[id] = (await callAction(id, who)).status;
        want[id] = expected(access, who);
      }
      expect(got).toEqual(want);
      // Refused calls never reach a service: no business write happened.
      if (who !== "admin") expect((await owner.query("SELECT data_version::text AS v FROM gtm.app_meta WHERE id = 1")).rows[0].v).toBe(dv0);
    });
  }
});

describe("P-4: the import upload route, by caller", () => {
  async function upload(who: keyof typeof cookies | null): Promise<number> {
    const { POST } = await import("@/app/api/import/upload/route");
    const form = new FormData();
    form.append("file", new File(["Company,Website\nP4 Probe Ltd,p4-probe.example\n"], "p4-probe.csv", { type: "text/csv" }));
    const body = new Request(`${BASE}/api/import/upload`, { method: "POST", body: form });
    const bytes = await body.arrayBuffer();
    const headers = { origin: BASE, "content-type": body.headers.get("content-type")!, "content-length": String(bytes.byteLength), ...(who ? { cookie: cookies[who] } : {}) };
    requestHeaders = new Headers({ ...headers, "x-forwarded-for": "10.78.0.2" });
    const res = await POST(new Request(`${BASE}/api/import/upload`, { method: "POST", headers, body: bytes }));
    return res.status;
  }

  it("is registered as admin", () => {
    expect(ROUTES["/api/import/upload"]).toBe("admin");
  });

  it("signed out 401, viewer 403, password-change pending 403, admin 201; refused callers stage nothing", async () => {
    const before = (await owner.query("SELECT count(*)::int AS n FROM gtm.import_batches")).rows[0].n;
    expect(await upload(null)).toBe(401);
    expect(await upload("viewer")).toBe(403);
    expect(await upload("mustChange")).toBe(403);
    expect((await owner.query("SELECT count(*)::int AS n FROM gtm.import_batches")).rows[0].n).toBe(before);
    expect(await upload("admin")).toBe(201);
    await owner.query("DELETE FROM gtm.import_batches WHERE file_name = 'p4-probe.csv'");
  });
});
