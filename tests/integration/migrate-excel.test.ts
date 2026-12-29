// migrate-excel (PLAN M2, AC-1 on synthetic data, AC-5, AC-6, D10) and
// check-invariants, on the synthetic 6-sheet workbook. The CLI runs as a child
// process against the shared test database (owner, label `test`).
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { Pool } from "pg";
import { afterAll, beforeEach, describe, expect, inject, it } from "vitest";
import { generateDataset } from "../../scripts/lib/synthetic/dataset";
import { syntheticWorkbookBuffer } from "../../scripts/lib/synthetic/workbook";
import { blockingCount, migrateWorkbook, preflight, readWorkbook } from "../../scripts/lib/migrate-excel-core";
import { invariantReport } from "../../scripts/lib/invariants";
import { searchAccounts } from "@/server/queries/accounts";
import { createDb } from "@/server/db/safe-db";
import { ctxOf, dbOf, emptyBusinessTables } from "../support/read-fixture";
import { all, one } from "../support/business-fixture";

const ROOT = path.resolve(import.meta.dirname, "../..");
const owner = new Pool({ connectionString: inject("ownerUrl"), max: 2 });
const app = new Pool({ connectionString: inject("appUrl"), max: 2 });
const expected = JSON.parse(readFileSync(path.join(ROOT, "tests/oracle/synthetic/expected-counts.json"), "utf8")) as { seed: number; today: string; counts: Record<string, number>; workbook: { reviewRows: Record<string, number> } };
const workbook = async () => readWorkbook(await syntheticWorkbookBuffer(generateDataset({ seed: expected.seed, today: expected.today })));
const cli = (args: string[]) =>
  spawnSync(path.join(ROOT, "node_modules/.bin/tsx"), ["scripts/migrate-excel.ts", ...args], { cwd: ROOT, env: { ...process.env, GTM_LOCAL_DATABASE_URL: inject("ownerUrl") }, encoding: "utf8" });

// Every test starts from empty business tables and loads what it needs: the tests pass in any order
// (`--sequence.shuffle`; a dry run used to see the rows an earlier test had loaded).
beforeEach(async () => {
  await emptyBusinessTables(owner);
});
afterAll(async () => {
  await emptyBusinessTables(owner);
  await app.end();
  await owner.end();
});

describe("migrate-excel on the synthetic workbook", () => {
  it("preflight finds nothing blocking", async () => {
    const p = preflight(await workbook());
    expect(blockingCount(p)).toBe(0);
  });

  it("a dry run passes every self-check and leaves the database empty", async () => {
    const c = await owner.connect();
    try {
      const r = await migrateWorkbook(c, await workbook(), { dryRun: true, at: new Date("2027-03-15T00:00:00Z"), expected: { accounts: 3407, prospects: 1338, deals: 368, dealsWithoutId: 51, pendingReviews: 32, tags: 16, fieldConflicts: 199, batches: 1 } });
      expect(r.checks).toEqual({});
      expect(r.ok).toBe(true);
      expect(r.counts).toMatchObject({ accounts: 3407, prospects: 1338, deals: 368, dealsWithoutId: 51, pendingReviews: 32, tags: 16, fieldConflicts: 199, batches: 1, reviewsSkipped: 1, sources: 2, sourcesExcluded: 1 });
    } finally {
      c.release();
    }
    expect(await one(owner, "SELECT count(*)::int AS n FROM gtm.accounts")).toEqual({ n: 0 });
  });

  it("the CLI loads it (AC-1 counts, field-by-field check inside the run), then check-invariants passes; a second load is refused", async () => {
    const run = cli(["--synthetic"]);
    expect(run.status, run.stdout + run.stderr).toBe(0);
    expect(run.stdout).toMatch(/^result ok=pass dryRun=no committed=yes$/m);
    expect(run.stdout).toMatch(/^replication_guard before_load=ok_none_present$/m);
    expect(run.stdout).toMatch(/^replication_guard after_load=ok_no_persisting_slot$/m);
    expect(run.stdout).not.toMatch(/check_failed/);
    const n = await one<Record<string, number>>(owner, `SELECT (SELECT count(*)::int FROM gtm.accounts) AS a, (SELECT count(*)::int FROM gtm.prospects) AS p, (SELECT count(*)::int FROM gtm.deals) AS d,
      (SELECT count(*)::int FROM gtm.deals WHERE deal_id IS NULL) AS dn, (SELECT count(*)::int FROM gtm.merge_reviews WHERE decision = 'pending') AS r,
      (SELECT count(*)::int FROM gtm.campaign_tags) AS t, (SELECT count(*)::int FROM gtm.timeline_events WHERE type = 'field_conflict') AS fc`);
    // Loaded = the workbook (check a); the synthetic workbook is not a fixed point of finalize
    // (PY's own finalize merges 5 prospect pairs on it, parity run r0), so step (e) applies
    // a "Migration normalization" batch: 5 prospect merges, each with its conflict.
    const loaded = (name: string, ev = "loaded") => Number(new RegExp(`^${ev} name=${name} n=(\\d+)$`, "m").exec(run.stdout)?.[1]);
    expect([loaded("accounts"), loaded("prospects"), loaded("deals"), loaded("pendingreviews"), loaded("tags"), loaded("fieldconflicts"), loaded("batches")]).toEqual([3407, 1338, 368, 32, 16, 199, 1]);
    expect(loaded("merges", "normalization")).toBe(5);
    expect(n).toEqual({ a: 3407, p: 1333, d: 368, dn: 51, r: 32, t: 16, fc: 204 });
    expect(await one(owner, "SELECT count(*)::int AS n FROM gtm.import_batches WHERE note = 'Migration normalization' AND status = 'committed'")).toEqual({ n: 1 });
    // Every event is by `migration` with a source label (AC-6); "Đã gộp" and "Giữ riêng" rows are mapped.
    expect(await one(owner, "SELECT count(*)::int AS n FROM gtm.timeline_events WHERE actor <> 'migration' OR coalesce(source_label, '') = ''")).toEqual({ n: 0 });
    expect((await all(owner, "SELECT decision FROM gtm.merge_reviews WHERE decision <> 'pending' ORDER BY decision")).map((r) => r.decision)).toEqual(["no", "yes"]);
    const inv = await invariantReport(createDb(owner));
    expect(inv.failures).toEqual(Object.fromEntries(Object.keys(inv.failures).map((k) => [k, 0])));
    expect(inv.ok).toBe(true);
    // AC-5 on synthetic data: Size band empty = the source's count.
    expect((await searchAccounts(ctxOf(dbOf(app)), { sizeBand: ["none"], pageSize: 1 })).total).toBe(expected.counts.accountsWithoutSizeBand);
    const ci = spawnSync(path.join(ROOT, "node_modules/.bin/tsx"), ["scripts/check-invariants.ts"], { cwd: ROOT, env: { ...process.env, GTM_LOCAL_DATABASE_URL: inject("ownerUrl") }, encoding: "utf8" });
    expect(ci.status, ci.stdout + ci.stderr).toBe(0);
    expect(ci.stdout).toMatch(/^result ok=pass$/m);
    const again = cli(["--synthetic", "--dry-run"]);
    expect(again.status).toBe(1);
  }, 180_000);

  it("check-invariants fails on a broken rollup; --reset needs --confirm; production refuses --reset", async () => {
    const load = cli(["--synthetic"]);
    expect(load.status, load.stdout + load.stderr).toBe(0);
    await owner.query("UPDATE gtm.accounts SET status = 'Qualified Lead' WHERE id = (SELECT id FROM gtm.accounts WHERE status = 'Target' LIMIT 1)");
    const ci = spawnSync(path.join(ROOT, "node_modules/.bin/tsx"), ["scripts/check-invariants.ts"], { cwd: ROOT, env: { ...process.env, GTM_LOCAL_DATABASE_URL: inject("ownerUrl") }, encoding: "utf8" });
    expect(ci.status).toBe(3);
    expect(ci.stdout).toMatch(/^invariant name=rollup_status n=1$/m);
    expect(cli(["--synthetic", "--reset"]).status).toBe(1);
    const r = cli(["--synthetic", "--dry-run", "--reset", "--confirm"]);
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(r.stdout).toMatch(/^result ok=pass dryRun=yes committed=no$/m);
  }, 180_000);
});

describe("migrate-excel refusals (G3 review)", () => {
  it("refuses when any business table already holds rows (goals excepted), and when a sheet is missing", async () => {
    await emptyBusinessTables(owner);
    await owner.query("INSERT INTO gtm.campaign_tags (name) VALUES ('Leftover')");
    const c = await owner.connect();
    try {
      await expect(migrateWorkbook(c, await workbook(), { dryRun: true, at: new Date() })).rejects.toThrow(/business tables already hold rows/);
      await owner.query("DELETE FROM gtm.campaign_tags");
      await owner.query("INSERT INTO gtm.goals (period, metric, target) VALUES ('2027-03', 'calls', 10)");
      const r = await migrateWorkbook(c, await workbook(), { dryRun: true, at: new Date() });
      expect(r.ok).toBe(true);
    } finally {
      c.release();
      await emptyBusinessTables(owner);
    }
    const wb = await workbook();
    wb.sheets.delete("Deals");
    wb.sheetNames = wb.sheetNames.filter((n) => n !== "Deals");
    const p = preflight(wb);
    expect(p.blocking_missing_sheet_3).toBe(1);
    expect(blockingCount(p)).toBeGreaterThan(0);
  }, 120_000);
});
