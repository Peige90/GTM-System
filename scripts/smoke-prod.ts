// pnpm smoke:prod — production smoke (PLAN M7.3 / M7.5, build plan G7b and M7.5; core in
// scripts/lib/smoke-core.ts). Read-only towards business data; output is check names, counts,
// statuses and timings only. You run it; nothing here runs in CI against production.
//
//   pnpm smoke:prod --target production --mode pre-data  [--viewer <email>]    M7.3 (schema, no customer data)
//   pnpm smoke:prod --target production --mode with-data --viewer <email>      M7.5 (AC-13 short, AC-6, AC-20, P-6)
//   pnpm smoke:prod --target production --perf --admin <email> [--rows 10000] [--no-import]
//        G4: page timings; G5 (user decision 27/12: cap 10,000): synthetic app-export upload → preview,
//        then Discard — never committed (PASS / LOWER-CAP). Runs AFTER M7.4 (the import gate blocks it
//        before). Every business table is counted before and after (read-only): anything but the one
//        discarded import_batches row, or a moved data_version, FAILS the run.
//   Local: --target local --url http://127.0.0.1:<port> (database: GTM_LOCAL_DATABASE_URL, owner).
//
// Passwords of the viewer / admin accounts are asked for (hidden), kept in memory, never printed.
// Database: owner role, every statement in a READ ONLY transaction that is rolled back.
// Production evidence: ~/GTM-evidence/smoke-prod-<time>.log.
import { chromium } from "@playwright/test";
import type { PoolClient } from "pg";
import type { CheckResult, Sql } from "./lib/db-checks";
import { failed, formatResults } from "./lib/db-checks";
import { writeEvidence } from "./lib/evidence";
import { askHidden, requireTty } from "./lib/prompt";
import { type SmokeMode, businessCounts, dbSmoke, httpSmoke, importProbe, navigationTimings, signIn, viewerSmoke } from "./lib/smoke-core";
import { openTarget } from "./lib/target-db";
import { MAX_APP_EXPORT_ROWS } from "../src/server/import-limits";

function flag(argv: string[], name: string): string | undefined {
  const i = argv.indexOf(name);
  if (i === -1) return undefined;
  const v = argv[i + 1];
  if (!v || v.startsWith("--")) throw new Error(`${name} needs a value.`);
  return v;
}

async function readOnly<T>(client: PoolClient, fn: (sql: Sql) => Promise<T>): Promise<T> {
  await client.query("BEGIN TRANSACTION READ ONLY");
  try {
    return await fn(async (text, params) => (await client.query(text, params)).rows);
  } finally {
    await client.query("ROLLBACK");
  }
}

async function password(label: string): Promise<string> {
  requireTty();
  const pw = await askHidden(`Password of the ${label} account (hidden): `);
  if (!pw) throw new Error("No password given.");
  return pw;
}

async function main(): Promise<number> {
  const argv = process.argv.slice(2);
  const perf = argv.includes("--perf");
  const modeArg = flag(argv, "--mode");
  if (!perf && modeArg !== "pre-data" && modeArg !== "with-data") throw new Error("Usage: pnpm smoke:prod --target <production|local> (--mode pre-data|with-data [--viewer <email>] | --perf --admin <email> [--rows N] [--no-import]) [--url <origin>]");
  const mode = modeArg as SmokeMode | undefined;
  const viewerEmail = flag(argv, "--viewer");
  const adminEmail = flag(argv, "--admin");
  if (mode === "with-data" && !viewerEmail) throw new Error("--mode with-data needs --viewer <email> (AC-20).");
  if (perf && !adminEmail) throw new Error("--perf needs --admin <email>.");
  const rows = Number(flag(argv, "--rows") ?? MAX_APP_EXPORT_ROWS);
  if (!Number.isInteger(rows) || rows < 2 || rows > MAX_APP_EXPORT_ROWS) throw new Error(`--rows must be an integer from 2 to ${MAX_APP_EXPORT_ROWS}.`);

  const target = openTarget(argv);
  const production = target.kind === "production";
  const baseUrl = production ? target.env.url : flag(argv, "--url");
  if (!baseUrl) throw new Error("--target local needs --url http://127.0.0.1:<port>.");
  if (!production && !/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(baseUrl)) throw new Error("--url must be a local origin with --target local.");
  // Locally there is no proxy in front: give Better Auth's IP rate limit a client IP, like Vercel does.
  const headers: Record<string, string> = production ? {} : { "x-forwarded-for": "10.250.0.9" };

  const results: CheckResult[] = [];
  const extra: string[] = [];
  type Snap = { counts: Record<string, number>; dataVersion: number; env: string | null };
  let before: Snap | undefined;
  const snapshot = async (): Promise<Snap> => {
    const c = await target.pool.connect();
    try {
      return await readOnly(c, async (sql) => ({
        counts: await businessCounts(sql),
        dataVersion: Number((await sql<{ v: string }>("SELECT data_version::text AS v FROM gtm.app_meta WHERE id = 1"))[0]!.v),
        env: (await sql<{ e: string | null }>("SELECT environment AS e FROM gtm.app_meta WHERE id = 1"))[0]!.e,
      }));
    } finally {
      c.release();
    }
  };
  try {
    const client = await target.pool.connect();
    try {
      const ownerRole = (await client.query<{ u: string }>("SELECT current_user AS u")).rows[0]!.u;
      if (mode) results.push(...(await readOnly(client, (sql) => dbSmoke(sql, { mode, ownerRole, expectEnvironment: production ? "production" : undefined }))));
    } finally {
      client.release();
    }
    if (perf && !argv.includes("--no-import")) before = await snapshot();

  if (mode) results.push(...(await httpSmoke(baseUrl, { headers })));

  const viewerPw = viewerEmail ? await password("viewer") : undefined;
  const adminPw = perf && adminEmail ? await password("admin") : undefined;
  if (viewerEmail || perf) {
    const browser = await chromium.launch({ headless: true });
    try {
      if (viewerEmail) {
        const context = await browser.newContext({ extraHTTPHeaders: headers, viewport: { width: 1440, height: 1000 } });
        results.push(...(await viewerSmoke(context, baseUrl, { email: viewerEmail, password: viewerPw! })));
        await context.close();
      }
      if (perf) {
        const context = await browser.newContext({ extraHTTPHeaders: production ? {} : { "x-forwarded-for": "10.250.0.10" }, viewport: { width: 1440, height: 1000 } });
        const page = await context.newPage();
        await signIn(page, baseUrl, { email: adminEmail!, password: adminPw! });
        const nav = await navigationTimings(page, baseUrl);
        for (const t of nav.timings) extra.push(`TIME  ${t.kind} ${t.page}: first ${t.firstMs} ms, warm p50 ${t.p50} ms, p95 ${t.p95} ms (${t.samples} runs)`);
        results.push(...nav.results);
        if (argv.includes("--no-import")) {
          extra.push("IMPORT PROBE skipped (--no-import)");
        } else {
          const p = await importProbe(page, baseUrl, rows);
          extra.push(`IMPORT PROBE ${p.verdict}: ${p.rows} rows, file ${p.fileBytes} bytes, stage ${p.stageMs ?? "-"} ms, preview ${p.previewMs ?? "-"} ms, discarded ${p.discarded ? "yes" : "no"} (budget ${p.budgetMs} ms per step) — ${p.detail}`);
          results.push({ name: "import probe (G5): stage and preview under half of maxDuration", ok: p.verdict === "PASS", detail: p.verdict });
          // Nothing may have been written but the one discarded batch row (read-only counts, owner connection).
          const after = await snapshot();
          const moved = Object.entries(after.counts).filter(([t, n]) => n !== (before!.counts[t] ?? 0) + (t === "import_batches" && p.stageMs !== undefined && p.verdict !== "BLOCKED" && p.verdict !== "FAILED" ? 1 : 0)).map(([t, n]) => `${t} ${before!.counts[t]} → ${n}`);
          if (after.dataVersion !== before!.dataVersion) moved.push(`data_version ${before!.dataVersion} → ${after.dataVersion}`);
          results.push({ name: "import probe wrote nothing (only its discarded batch row)", ok: moved.length === 0, ...(moved.length ? { detail: moved.join("; ") } : { detail: "every business table unchanged" }) });
          if (p.batchId) {
            // Read the batch back (read-only): discarded, its staged rows gone (G6 review S5).
            const c = await target.pool.connect();
            try {
              const [b] = await readOnly(c, (sql) => sql<{ status: string; cleared: boolean }>("SELECT status, staged_rows IS NULL AS cleared FROM gtm.import_batches WHERE id = $1", [p.batchId]));
              results.push({ name: "import probe batch discarded (expired, staged rows dropped)", ok: b?.status === "expired" && b.cleared === true, detail: b ? `${b.status}${b.cleared ? "" : ", staged rows still there: press Discard on /import/<batch>"}` : "batch not found" });
            } finally {
              c.release();
            }
          }
        }
        await context.close();
      }
    } finally {
      await browser.close();
    }
  }

  } finally {
    await target.pool.end();
  }

  const lines = [...formatResults(results), ...extra];
  const badOnes = failed(results);
  lines.push(badOnes.length ? `smoke FAILED (${badOnes.length} of ${results.length})` : `smoke PASSED (${results.length} checks)`);
  for (const l of lines) console.log(l);
  if (production) console.log(`Evidence saved to ${writeEvidence("smoke-prod", [`args: ${argv.filter((a) => a !== viewerEmail && a !== adminEmail).join(" ")}`, ...lines])}`);
  return badOnes.length ? 1 : 0;
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (err: unknown) => {
    console.error(err instanceof Error ? err.message.split("\n")[0] : "smoke failed");
    process.exitCode = 1;
  },
);
