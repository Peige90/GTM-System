// pnpm smoke:prod against the local production build (G6; PLAN M7.3/M7.5): the same core the user runs
// on production. Signed-out HTTP checks, the database part (here the seeded e2e database: pre-data must
// FAIL on it, with-data passes except the migrate-excel batch it never had), the viewer in a real
// browser, page timings and the import probe on a few synthetic rows. The CLI run proves its output
// carries statuses and counts only.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { expect, test } from "@playwright/test";
import { failed } from "../../scripts/lib/db-checks";
import { dbSmoke, httpSmoke, importProbe, navigationTimings, viewerSmoke } from "../../scripts/lib/smoke-core";
import { adminSql, ensureSeed, freshContext, newCredentials, owner, register, signIn } from "./support/app";

const base = process.env.E2E_BASE_URL!;
const xff = { "x-forwarded-for": "10.77.0.1" };
const sql = async (text: string, params?: unknown[]) => (await owner.query(text, params)).rows;
const ownerRole = async () => (await owner.query<{ u: string }>("SELECT current_user AS u")).rows[0]!.u;

test.beforeAll(async () => {
  await ensureSeed();
  // Production has an approved admin (create-admin); the database checks expect one, so make sure of it here.
  await owner.query("INSERT INTO gtm.auth_user (name, email, role, status, banned) VALUES ('Smoke DB Admin', $1, 'admin', 'approved', false)", [newCredentials("Smoke DB Admin").email]);
});

test("signed out: pages go to /login, routes 401, disabled auth paths 404, no middleware bypass, CSP + HSTS", async () => {
  const r = await httpSmoke(base, { headers: xff });
  expect(failed(r)).toEqual([]);
  expect(r.map((x) => x.name.split(":")[0])).toEqual(["AC-13", "P-4", "Better Auth get-session signed out", "P-4", "CVE-2025-29927", "security headers on /login"]);
});

test("database part: P-6 and counts; pre-data refuses a database with rows, with-data needs the migrate-excel batch", async () => {
  const pre = await dbSmoke(sql, { mode: "pre-data", ownerRole: await ownerRole() });
  expect(failed(pre).map((f) => f.name)).toEqual(["pre-data: business tables empty (goals/goal_audit from seed-goals allowed)"]);
  expect(failed(pre)[0]!.detail).toMatch(/^accounts: \d+; prospects: \d+/);
  const withData = await dbSmoke(sql, { mode: "with-data", ownerRole: await ownerRole() });
  expect(failed(withData).map((f) => f.name)).toEqual(["with-data: migrate-excel batch committed"]);
  expect(withData.find((r) => r.name.startsWith("AC-6"))).toMatchObject({ ok: true });
  expect(withData.find((r) => r.name.startsWith("with-data: accounts"))!.detail).toMatch(/^accounts \d+, prospects \d+, deals \d+$/);
});

test("viewer (AC-20, AC-13 short): read pages without write controls, admin pages not found, upload/export 403, sign-out closes", async ({ browser }) => {
  const reg = await (await freshContext(browser)).newPage();
  const viewer = newCredentials("Smoke Viewer");
  await register(reg, viewer);
  await adminSql.approve(viewer.email);
  const results = await viewerSmoke(await freshContext(browser), base, viewer);
  expect(failed(results)).toEqual([]);
  expect(results.map((r) => r.name)).toEqual([
    "AC-13: the viewer signs in",
    "AC-20: read pages render for the viewer with no write control",
    "AC-20: admin pages are not found for the viewer",
    "AC-20 / P-4: upload and export answer 403 to the viewer",
    "AC-13: after sign-out the next request goes to /login",
  ]);
  expect(results[1]!.detail).toBe("6 pages");
});

test("perf: page timings and the import probe (synthetic app export, upload → preview → discard; nothing written)", async ({ browser }) => {
  test.setTimeout(240_000);
  const page = await (await freshContext(browser)).newPage();
  const admin = newCredentials("Smoke Admin");
  await register(page, admin);
  await adminSql.approve(admin.email);
  await adminSql.makeAdmin(admin.email);
  await signIn(page, admin);
  await expect(page.getByTestId("dashboard")).toBeVisible();
  const nav = await navigationTimings(page, base, { samples: 2 });
  expect(nav.timings.map((t) => `${t.kind} ${t.page}`)).toEqual(["load /", "load /accounts", "load /accounts?mode=prospects", "load /campaigns", "navigate /accounts", "navigate /campaigns", "navigate /"]);
  for (const t of nav.timings) expect(t.p95).toBeGreaterThan(0);
  // Preview only, then Discard: nothing committed, no business record, data_version unchanged, staged rows gone.
  const dv = async () => Number((await owner.query("SELECT data_version FROM gtm.app_meta")).rows[0].data_version);
  const counts = async () => (await owner.query("SELECT (SELECT count(*) FROM gtm.accounts)::int AS a, (SELECT count(*) FROM gtm.prospects)::int AS p, (SELECT count(*) FROM gtm.timeline_events)::int AS e, (SELECT count(*) FROM gtm.merge_reviews)::int AS r")).rows[0];
  const [dv0, c0] = [await dv(), await counts()];
  const probe = await importProbe(page, base, 6);
  expect(probe).toMatchObject({ verdict: "PASS", rows: 6, discarded: true });
  expect(probe.previewMs! + probe.stageMs!).toBeGreaterThan(0);
  expect(await dv()).toBe(dv0);
  expect(await counts()).toEqual(c0);
  expect((await owner.query("SELECT count(*)::int AS n FROM gtm.accounts WHERE account_key LIKE 'perf-probe-%.example'")).rows[0].n).toBe(0);
  expect((await owner.query("SELECT status, staged_rows IS NULL AS cleared, error_code FROM gtm.import_batches WHERE file_name = 'perf-probe-app-export.xlsx' ORDER BY created_at DESC LIMIT 1")).rows[0]).toEqual({ status: "expired", cleared: true, error_code: "DISCARDED" });
});

test("the CLI prints statuses and counts only, and exits 1 when a check fails", async () => {
  const r = await promisify(execFile)(process.execPath, ["--import", "tsx", "scripts/smoke-prod.ts", "--target", "local", "--url", base.replace("localhost", "127.0.0.1"), "--mode", "pre-data"], {
    cwd: process.cwd(),
    env: { ...process.env, GTM_LOCAL_DATABASE_URL: process.env.E2E_OWNER_URL },
  }).then(
    (x) => ({ code: 0, out: x.stdout }),
    (e: { code: number; stdout: string }) => ({ code: e.code, out: e.stdout }),
  );
  expect(r.code).toBe(1);
  const lines = r.out.trim().split("\n");
  expect(lines.filter((l) => l.startsWith("FAIL"))).toEqual([expect.stringMatching(/^FAIL {2}pre-data: business tables empty/)]);
  expect(lines.at(-1)).toMatch(/^smoke FAILED \(1 of \d+\)$/);
  expect(r.out).not.toMatch(/@|example\.test|password/i);
});
