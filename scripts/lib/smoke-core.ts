// Core of `pnpm smoke:prod` (PLAN M7.3 / M7.5, build plan G6/G7), separate from the
// terminal so the e2e suite runs it against a local production build. Read-only
// towards business data: it never creates, edits or deletes a record. The opt-in
// import probe stages and previews synthetic rows, then discards the batch (never
// committed; checked by smoke-prod with before/after counts). Output: check names, counts, HTTP statuses and timings — never a
// row value, an email or a password.
//
//   dbSmoke      owner connection in a READ ONLY transaction: environment label, P-6,
//                business-table counts (pre-data: empty, so migrate-excel can run;
//                with-data: migrated, AC-6 = 0), approved admins
//   httpSmoke    signed out (AC-13 short, P-4): every registry page → /login, API
//                routes 401, disabled Better Auth paths 404, the x-middleware-subrequest
//                header (CVE-2025-29927) and a forged session cookie do not get in,
//                nonce CSP + HSTS
//   viewerSmoke  a real browser signed in as a viewer (AC-20): read pages render with
//                no write control, admin pages are not found, upload and export 403,
//                after sign-out the app is closed again (AC-13 short)
//   navigationTimings  page loads and client-side navigations (G4: CSP nonce ⇒ every
//                page renders per request), p50/p95 against AC-4's 1 s
//   importProbe  G5 condition (cap 10,000, user decision 27/12): a synthetic app-export file of
//                N Accounts + Prospects rows through upload → preview in the real UI, then
//                Discard (never committed), each step against 150 s ⇒ PASS or LOWER-CAP
import type { BrowserContext, Locator, Page } from "@playwright/test";
import { ACC_COLS, DEAL_COLS, PRO_COLS, PROSPECT_TAGS_COL } from "../../src/domain/fields";
import { DISABLED_AUTH_PATHS, PAGES } from "../../src/server/auth/registry";
import { BUSINESS_TABLES } from "../../src/server/db/table-groups";
import { IMPORT_ENGINE_BUDGET_MS, MAX_APP_EXPORT_ROWS } from "../../src/server/import-limits";
import { dataSheetSpecs } from "../../src/server/io/export";
import { type XCell, workbookBytes } from "../../src/server/io/xlsx";
import { type CheckResult, type Sql, catalogChecks } from "./db-checks";

export type SmokeMode = "pre-data" | "with-data";
export type Fetch = typeof fetch;

const ok = (name: string, detail?: string): CheckResult => ({ name, ok: true, ...(detail ? { detail } : {}) });
const bad = (name: string, detail: string): CheckResult => ({ name, ok: false, detail });
const check = (name: string, problems: string[], okDetail?: string): CheckResult => (problems.length ? bad(name, problems.join("; ")) : ok(name, okDetail));

/** Seeded before the cutover by seed-goals (G7 bootstrap); migrate-excel accepts them (scripts/lib/migrate-excel-core.ts). */
const PRE_DATA_ALLOWED = new Set(["goals", "goal_audit"]);

async function count(sql: Sql, query: string, params?: unknown[]): Promise<number> {
  const [r] = await sql<{ n: number }>(query, params);
  return Number(r!.n);
}

export async function businessCounts(sql: Sql): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const t of BUSINESS_TABLES) out[t] = await count(sql, `SELECT count(*)::int AS n FROM gtm."${t}"`);
  return out;
}

/** Database part (owner, READ ONLY). `expectEnvironment` = production on production. */
export async function dbSmoke(sql: Sql, opts: { mode: SmokeMode; ownerRole: string; expectEnvironment?: string }): Promise<CheckResult[]> {
  const results = await catalogChecks(sql, { ownerRole: opts.ownerRole, expectEnvironment: opts.expectEnvironment });
  if (results.some((r) => r.name === "schema gtm exists" && !r.ok)) return results;
  const counts = await businessCounts(sql);
  const migrated = await count(sql, "SELECT count(*)::int AS n FROM gtm.import_batches WHERE status = 'committed' AND llm_source = 'migrate-excel'");
  if (opts.mode === "pre-data") {
    const nonEmpty = Object.entries(counts).filter(([t, n]) => n > 0 && !PRE_DATA_ALLOWED.has(t));
    results.push(check("pre-data: business tables empty (goals/goal_audit from seed-goals allowed)", nonEmpty.map(([t, n]) => `${t}: ${n}`), `goals ${counts.goals}`));
  } else {
    const missing = (["accounts", "prospects", "deals"] as const).filter((t) => !(counts[t]! > 0));
    results.push(check("with-data: accounts, prospects and deals loaded", missing.map((t) => `${t}: 0`), `accounts ${counts.accounts}, prospects ${counts.prospects}, deals ${counts.deals}`));
    // The marker batch, plus the "Migration normalization" batch when finalize changed something (M2.6e).
    results.push(check("with-data: migrate-excel batch committed", migrated >= 1 ? [] : ["none"], `${migrated}`));
    const ac6 = await count(sql, "SELECT count(*)::int AS n FROM gtm.timeline_events WHERE coalesce(source_label, '') = ''");
    results.push(check("AC-6: every timeline event has a source label", ac6 ? [`${ac6} without`] : [], `${counts.timeline_events} events`));
  }
  const users = await sql<{ status: string; role: string; n: number }>("SELECT status, role, count(*)::int AS n FROM gtm.auth_user GROUP BY 1, 2 ORDER BY 1, 2");
  const admins = users.filter((u) => u.status === "approved" && u.role === "admin").reduce((a, u) => a + u.n, 0);
  results.push(check("at least one approved admin", admins ? [] : ["none"], users.map((u) => `${u.status}/${u.role} ${u.n}`).join(", ")));
  return results;
}

const concrete = (route: string) => route.replace(/\[[^\]]+\]/g, "00000000-0000-4000-8000-000000000000");

/**
 * Where a signed-out request ended: 401, a redirect to /login, or — when a (forged) session cookie gets the
 * request past the proxy — the streamed redirect of the page guard: the static shell with a meta refresh to
 * /login and the guard's NEXT_REDIRECT digest, and no page content (pages render per request: CSP nonce, G4).
 */
async function closed(res: Response): Promise<boolean> {
  if (res.status === 401) return true;
  if (res.status >= 300 && res.status < 400) return /^(https?:\/\/[^/]+)?\/login(\?|$)/.test(res.headers.get("location") ?? "");
  if (res.status !== 200) return false;
  const html = await res.text();
  return (
    html.includes('http-equiv="refresh" content="1;url=/login"') &&
    html.includes("NEXT_REDIRECT;replace;/login;307;") &&
    !/NEXT_REDIRECT;[a-z]+;(?!\/login;)/.test(html) &&
    !/data-testid="(dashboard|list-accounts|list-prospects|campaigns|account-detail)"/.test(html)
  );
}

/** Signed-out HTTP checks (no browser). `headers` adds e.g. x-forwarded-for locally. */
export async function httpSmoke(baseUrl: string, opts: { fetch?: Fetch; headers?: Record<string, string> } = {}): Promise<CheckResult[]> {
  const f = opts.fetch ?? fetch;
  const h = opts.headers ?? {};
  const get = (p: string, extra: Record<string, string> = {}) => f(new URL(p, baseUrl), { redirect: "manual", headers: { ...h, ...extra } });
  const post = (p: string, body: BodyInit, extra: Record<string, string> = {}) => f(new URL(p, baseUrl), { method: "POST", redirect: "manual", body, headers: { origin: baseUrl, ...h, ...extra } });
  const results: CheckResult[] = [];

  const pageProblems: string[] = [];
  let publicOk = 0;
  for (const [route, access] of Object.entries(PAGES)) {
    const res = await get(concrete(route));
    if (access === "public") {
      if (res.status === 200) publicOk++;
      else pageProblems.push(`${route} ${res.status}`);
    } else if (!(await closed(res))) pageProblems.push(`${route} ${res.status}`);
  }
  results.push(check("AC-13: signed out, every page goes to /login (public pages 200)", pageProblems, `${Object.keys(PAGES).length} pages, ${publicOk} public`));

  const routeProblems: string[] = [];
  const expect401 = async (label: string, res: Promise<Response>) => {
    const r = await res;
    if (r.status !== 401) routeProblems.push(`${label} ${r.status}`);
  };
  await expect401("GET /api/cron/daily (no secret)", get("/api/cron/daily"));
  await expect401("GET /api/cron/daily (wrong secret)", get("/api/cron/daily", { authorization: "Bearer not-the-secret" }));
  const form = new FormData();
  form.append("file", new Blob(["Company\nSmoke Probe\n"], { type: "text/csv" }), "smoke.csv");
  await expect401("POST /api/import/upload", post("/api/import/upload", form));
  await expect401("POST /api/export", post("/api/export", JSON.stringify({ kind: "recovery" }), { "content-type": "application/json" }));
  results.push(check("P-4: API routes answer 401 signed out (cron without the secret too)", routeProblems, "4 requests"));

  const session = await get("/api/auth/get-session");
  const sessionBody = session.status === 200 ? await session.text() : "";
  results.push(check("Better Auth get-session signed out: 200, no session", session.status === 200 && /^(null|)$/.test(sessionBody.trim()) ? [] : [`${session.status}`]));

  const authProblems: string[] = [];
  for (const p of DISABLED_AUTH_PATHS) {
    for (const res of [await get(`/api/auth${p}`), await post(`/api/auth${p}`, "{}", { "content-type": "application/json" })]) {
      if (res.status !== 404) authProblems.push(`${p} ${res.status}`);
    }
  }
  results.push(check("P-4: disabled Better Auth paths (admin plugin, impersonation, …) answer 404", authProblems, `${DISABLED_AUTH_PATHS.length} paths × GET/POST`));

  const bypass: string[] = [];
  const sub = { "x-middleware-subrequest": "middleware:middleware:middleware:middleware:middleware" };
  const subSrc = { "x-middleware-subrequest": "src/proxy:src/proxy:src/proxy:src/proxy:src/proxy" };
  const forged = { cookie: "better-auth.session_token=forged.forged; __Secure-better-auth.session_token=forged.forged" };
  for (const [label, headers] of [["x-middleware-subrequest", sub], ["x-middleware-subrequest (src/proxy)", subSrc], ["forged session cookie", forged], ["both", { ...sub, ...forged }]] as const) {
    for (const p of ["/", "/accounts", "/admin/users"]) {
      const res = await get(p, headers);
      if (!(await closed(res))) bypass.push(`${label} ${p} ${res.status}`);
    }
  }
  results.push(check("CVE-2025-29927: x-middleware-subrequest and forged cookies do not get in", bypass, "12 requests"));

  const login = await get("/login");
  const csp = login.headers.get("content-security-policy") ?? "";
  const hsts = login.headers.get("strict-transport-security") ?? "";
  results.push(
    check("security headers on /login: nonce CSP with strict-dynamic, HSTS", [
      ...(/script-src 'self' 'nonce-[^']+' 'strict-dynamic'/.test(csp) ? [] : ["CSP"]),
      ...(/frame-ancestors 'none'/.test(csp) ? [] : ["frame-ancestors"]),
      ...(/max-age=\d+/.test(hsts) ? [] : ["HSTS"]),
    ]),
  );
  return results;
}

export type Credentials = { email: string; password: string };

/** Signs in through the login form (Better Auth's IP rate limit applies, like a person). */
export async function signIn(page: Page, baseUrl: string, c: Credentials): Promise<void> {
  await page.goto(new URL("/login", baseUrl).toString());
  await page.getByLabel("Email").fill(c.email);
  await page.getByLabel("Password").fill(c.password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  // Say why a sign-in failed (the login page's own message: wrong password, locked,
  // rate limited, not approved) instead of a bare 30 s timeout. Never the password.
  const dashboard = page.getByTestId("dashboard");
  const refused = page.getByTestId("auth-message");
  const first = await Promise.race([
    dashboard.waitFor({ timeout: 30_000 }).then(() => "dashboard" as const),
    refused.waitFor({ timeout: 30_000 }).then(() => "refused" as const),
  ]).catch(() => "timeout" as const);
  if (first === "dashboard") return;
  if (first === "refused") {
    const message = (await refused.innerText({ timeout: 2_000 }).catch(() => "")).replace(/\s+/g, " ").trim().slice(0, 200);
    throw new Error(`Sign-in as ${c.email} was refused: ${message || "the login page showed an error"}`);
  }
  throw new Error(`Sign-in as ${c.email} did not reach the dashboard within 30 s and the login page showed no error (still on ${new URL(page.url()).pathname}).`);
}

/**
 * Whether an element shows up within a few seconds. isVisible() answers at once,
 * and pages stream (Cache Components): on a slow runner the not-found text or the
 * sidebar can arrive a moment after goto() returns (CI flake 28/12 on /review).
 */
async function shows(locator: Locator, timeout = 5_000): Promise<boolean> {
  return locator.first().waitFor({ state: "visible", timeout }).then(() => true, () => false);
}

const WRITE_CONTROL = /^(import|add note|tag|edit|unlock|delete|new campaign|mark as final|approve|reject|disable|temp password|add tag|remove tag)\b/i;

/** AC-20 with a real viewer session (and AC-13 short: sign-out closes the app again). */
export async function viewerSmoke(context: BrowserContext, baseUrl: string, viewer: Credentials): Promise<CheckResult[]> {
  const page = await context.newPage();
  const results: CheckResult[] = [];
  const url = (p: string) => new URL(p, baseUrl).toString();
  try {
    await signIn(page, baseUrl, viewer);
    results.push(ok("AC-13: the viewer signs in"));
    const readPages = ["/", "/accounts", "/accounts?mode=prospects", "/campaigns"];
    await page.goto(url("/accounts"));
    const firstAccount = await page.locator('a[href^="/accounts/"]').first().getAttribute("href", { timeout: 5_000 }).catch(() => null);
    if (firstAccount) readPages.push(firstAccount.split("?")[0]!, `${firstAccount.split("?")[0]}?tab=timeline`);
    const readProblems: string[] = [];
    for (const p of readPages) {
      const res = await page.goto(url(p));
      if (res?.status() !== 200) readProblems.push(`${p.startsWith("/accounts/") ? "/accounts/[id]" : p} ${res?.status()}`);
      else if (!(await shows(page.getByTestId("sidebar")))) readProblems.push(`${p} no sidebar`);
      const names = await page.locator("button, a, [role=button]").evaluateAll((els) => els.map((e) => (e.getAttribute("aria-label") ?? e.textContent ?? "").trim()));
      const writes = names.filter((n) => WRITE_CONTROL.test(n));
      if (writes.length) readProblems.push(`${p.startsWith("/accounts/") ? "/accounts/[id]" : p}: ${writes.length} write control(s)`);
    }
    results.push(check("AC-20: read pages render for the viewer with no write control", readProblems, `${readPages.length} pages${firstAccount ? "" : " (no account yet: detail skipped)"}`));

    const adminProblems: string[] = [];
    const adminPages = Object.entries(PAGES).filter(([, a]) => a === "admin").map(([p]) => concrete(p));
    for (const p of adminPages) {
      await page.goto(url(p));
      if (!(await shows(page.getByText("This page could not be found.")))) adminProblems.push(p);
    }
    results.push(check("AC-20: admin pages are not found for the viewer", adminProblems, `${adminPages.length} pages`));

    const upload = await page.request.post(url("/api/import/upload"), { headers: { origin: baseUrl }, multipart: { file: { name: "viewer.csv", mimeType: "text/csv", buffer: Buffer.from("Company\nViewer Probe\n") } } });
    const exported = await page.request.post(url("/api/export"), { headers: { origin: baseUrl, "content-type": "application/json" }, data: JSON.stringify({ kind: "recovery" }) });
    results.push(check("AC-20 / P-4: upload and export answer 403 to the viewer", [upload.status(), exported.status()].filter((s) => s !== 403).map(String), "2 requests"));

    await page.request.post(url("/api/auth/sign-out"), { headers: { origin: baseUrl, "content-type": "application/json" }, data: "{}" });
    await page.goto(url("/accounts"));
    results.push(check("AC-13: after sign-out the next request goes to /login", new URL(page.url()).pathname === "/login" ? [] : [new URL(page.url()).pathname]));
  } catch (err) {
    results.push(bad("viewer smoke", err instanceof Error ? err.message.split("\n")[0]!.slice(0, 200) : "failed"));
  } finally {
    await page.close();
  }
  return results;
}

const pct = (xs: number[], p: number) => {
  if (!xs.length) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)]!;
};

export type Timing = { page: string; kind: "load" | "navigate"; firstMs: number; p50: number; p95: number; samples: number };

/**
 * G4 note: page timings on the deployed app. Full loads (Navigation Timing: request start → load event; the
 * first one reported apart, it may wake the database) and client-side navigations from the sidebar (click →
 * the RSC response is complete). `samples` warm runs per page.
 */
export async function navigationTimings(page: Page, baseUrl: string, opts: { pages?: string[]; samples?: number } = {}): Promise<{ timings: Timing[]; results: CheckResult[] }> {
  const pages = opts.pages ?? ["/", "/accounts", "/accounts?mode=prospects", "/campaigns"];
  const samples = opts.samples ?? 5;
  const timings: Timing[] = [];
  const loadOnce = async (p: string) => {
    await page.goto(new URL(p, baseUrl).toString(), { waitUntil: "load" });
    return page.evaluate(() => {
      const n = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming;
      return Math.round(n.loadEventEnd - n.startTime);
    });
  };
  for (const p of pages) {
    const first = await loadOnce(p);
    const warm: number[] = [];
    for (let i = 0; i < samples; i++) warm.push(await loadOnce(p));
    timings.push({ page: p, kind: "load", firstMs: first, p50: pct(warm, 50), p95: pct(warm, 95), samples });
  }
  // Client-side navigation: click the sidebar link, stop when the target page's content is on screen
  // (Partial Prefetching may have fetched part of it already, as it would for a person).
  const marker: Record<string, string> = { "/accounts": "list-accounts", "/campaigns": "campaigns", "/": "dashboard" };
  for (const href of Object.keys(marker)) {
    const runs: number[] = [];
    for (let i = 0; i < samples + 1; i++) {
      await page.goto(new URL(href === "/" ? "/accounts" : "/", baseUrl).toString(), { waitUntil: "load" });
      const t0 = Date.now();
      await page.getByTestId("sidebar").locator(`a[href="${href}"]`).first().click();
      await page.getByTestId(marker[href]!).waitFor({ timeout: 60_000 });
      runs.push(Date.now() - t0);
    }
    timings.push({ page: href, kind: "navigate", firstMs: runs[0]!, p50: pct(runs.slice(1), 50), p95: pct(runs.slice(1), 95), samples });
  }
  const slow = timings.filter((t) => t.p95 >= 1000).map((t) => `${t.kind} ${t.page} p95 ${t.p95} ms`);
  return { timings, results: [check("AC-4: warm page loads and navigations p95 < 1 s", slow, `${timings.length} measurements`)] };
}

/**
 * The synthetic app-export file of the G5 perf test, for a target that may be empty: `rows` Accounts + Prospects
 * rows, half new accounts and half one new prospect each (the expensive case: PY account matching and
 * similar_accounts run per new account). Names and domains are made up (`*.example`); never real data.
 */
export async function syntheticAppExport(rows: number, at = new Date()): Promise<Uint8Array> {
  const n = Math.ceil(rows / 2);
  const acc = (i: number): XCell[] => {
    const v: Record<string, XCell> = { "Account key": `perf-probe-${i}.example`, Company: `Perf Probe Company ${i}`, Website: `perf-probe-${i}.example`, Country: "Singapore", Region: "SEA", Segment: "Direct client", "Business line": "GEM", "Account type": "Direct client", Status: "Target", Outcome: "Not started" };
    return ACC_COLS.map((c) => v[c] ?? null);
  };
  const pro = (i: number): XCell[] => {
    const v: Record<string, XCell> = { "Prospect key": `p${i}@perf-probe-${i}.example`, "Account key": `perf-probe-${i}.example`, Company: `Perf Probe Company ${i}`, "Full name": `Perf Person ${i}`, Email: `p${i}@perf-probe-${i}.example`, Title: "Director", Seniority: "VP / Director / Head", Status: "Target", Outcome: "Not started" };
    return [...PRO_COLS.map((c) => v[c] ?? null), null];
  };
  const accounts: XCell[][] = [[...ACC_COLS], ...Array.from({ length: n }, (_, i) => acc(i))];
  const prospects: XCell[][] = [[...PRO_COLS, PROSPECT_TAGS_COL], ...Array.from({ length: rows - n }, (_, i) => pro(i))];
  return workbookBytes(dataSheetSpecs({ Accounts: accounts, Prospects: prospects, Deals: [[...DEAL_COLS]] }), at);
}

export type ProbeVerdict = "PASS" | "LOWER-CAP" | "BLOCKED" | "FAILED";
export type ProbeResult = { verdict: ProbeVerdict; rows: number; fileBytes: number; batchId?: string; stageMs?: number; previewMs?: number; discarded?: boolean; budgetMs: number; detail: string };

/**
 * G5 condition, user decision 27/12 (cap 10,000): stage and preview each < 150 s ⇒ PASS (and a note when the
 * preview used under half of that: raising the cap could be considered, after measuring the larger size);
 * a step ≥ 150 s ⇒ LOWER-CAP. The commit is never run on production (see importProbe); on the Mac it took
 * about as long as the preview.
 */
export function probeVerdict(steps: { stageMs: number; previewMs: number }, rows: number, budgetMs = IMPORT_ENGINE_BUDGET_MS): Pick<ProbeResult, "verdict" | "detail"> {
  const worst = Math.max(steps.stageMs, steps.previewMs);
  if (worst >= budgetMs) {
    const next = Math.max(1_000, Math.floor((rows * budgetMs) / worst / 1_000) * 1_000);
    return { verdict: "LOWER-CAP", detail: `slowest step ${Math.round(worst / 1000)} s ≥ ${budgetMs / 1000} s at ${rows} rows: rerun with --rows ${next} and set MAX_APP_EXPORT_ROWS to the largest row count whose steps pass` };
  }
  const headroom = steps.previewMs < budgetMs / 2 ? `; preview used under half the budget: raising the cap above ${MAX_APP_EXPORT_ROWS} could be considered (measure the larger size first)` : "";
  return { verdict: "PASS", detail: `stage and preview under ${budgetMs / 1000} s at ${rows} rows (commit not run on production; on the Mac it took about as long as the preview)${headroom}` };
}

/**
 * The G5 probe on the deployed app, safe on a database with customer data (it runs after M7.4): upload (stage)
 * → preview of a synthetic app-export file in the real UI, then **Discard** — the batch's staged rows are dropped
 * and it ends `expired`; nothing is committed, no business record is written, data_version does not move. The
 * caller (smoke-prod) checks that afterwards with a read-only count of every business table. Before the data
 * migration the production import gate refuses the upload: verdict BLOCKED.
 */
export async function importProbe(page: Page, baseUrl: string, rows: number): Promise<ProbeResult> {
  const bytes = await syntheticAppExport(rows);
  const base = { rows, fileBytes: bytes.byteLength, budgetMs: IMPORT_ENGINE_BUDGET_MS };
  const url = (p: string) => new URL(p, baseUrl).toString();
  let t = Date.now();
  const res = await page.request.post(url("/api/import/upload"), {
    headers: { origin: baseUrl },
    multipart: { file: { name: "perf-probe-app-export.xlsx", mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", buffer: Buffer.from(bytes) } },
    timeout: 300_000,
  });
  const stageMs = Date.now() - t;
  const body = (await res.json().catch(() => null)) as { batchId?: string; code?: string } | null;
  if (res.status() !== 201 || !body?.batchId) {
    if (body?.code === "PII_GATE") return { ...base, stageMs, verdict: "BLOCKED", detail: "the production import gate refuses imports until migrate-excel has run: run the probe after M7.4" };
    return { ...base, stageMs, verdict: "FAILED", detail: `upload answered ${res.status()} ${body?.code ?? ""}`.trim() };
  }
  const batchId = body.batchId;
  let previewMs: number | undefined;
  let discarded = false;
  try {
    await page.goto(url(`/import/${batchId}`));
    await page.getByTestId("import-preview").waitFor({ timeout: 60_000 });
    t = Date.now();
    await page.getByTestId("import-preview").click();
    await page.getByTestId("import-summary").waitFor({ timeout: 300_000 });
    previewMs = Date.now() - t;
  } finally {
    // Always discard, also after a preview timeout or any error above (G6 review S5).
    discarded = await discardBatch(page, baseUrl, batchId);
  }
  return { ...base, batchId, stageMs, previewMs, discarded, ...probeVerdict({ stageMs, previewMs: previewMs! }, rows) };
}

/** Presses Discard on the batch page (it is shown on the preview step); falls back to opening the page again. */
async function discardBatch(page: Page, baseUrl: string, batchId: string): Promise<boolean> {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      if (attempt > 0 || !(await page.getByTestId("import-discard").isVisible())) {
        await page.goto(new URL(`/import/${batchId}`, baseUrl).toString());
        if (!(await page.getByTestId("import-discard").isVisible({ timeout: 10_000 }).catch(() => false))) {
          await page.getByTestId("import-preview").click({ timeout: 10_000 });
          await page.getByTestId("import-discard").waitFor({ timeout: 300_000 });
        }
      }
      await page.getByTestId("import-discard").click();
      await page.waitForURL((u) => new URL(u).pathname === "/import", { timeout: 60_000 });
      return true;
    } catch {
      /* try once more from a fresh page */
    }
  }
  return false;
}
