// M6 export on the real-size synthetic dataset (gate G5, synthetic data only):
//   AC-12 / D9  export → the file's bytes → the import reader → ingestAppExport
//               gives an EMPTY ChangeSet, with locked fields, tags, notes,
//               research, D18 / D19 records, an alias (review Yes) in the data;
//               an edited prospect Status changes only that prospect; a scoped
//               export goes through the real import (stage → preview → commit)
//               and writes nothing but the batch row;
//   scope       filter (POST body, search text included) / selected ids = the
//               list's own counts; audit row with counts, never a value;
//   perf        data export and recovery file well under the route's
//               maxDuration (EXPORT_MAX_DURATION_S, budget 50%), time and peak
//               memory printed for the gate report.
import ExcelJS from "exceljs";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { isEmptyChangeSet } from "@/domain/changeset";
import { ingestAppExport, isAppExport, type EngineTable } from "@/domain/engine/index";
import { readTableRows } from "@/domain/reader";
import { searchAccounts } from "@/server/queries/accounts";
import { searchProspects } from "@/server/queries/prospects";
import { EXPORT_MAX_DURATION_S, MAX_APP_EXPORT_ROWS, MAX_IMPORT_ROWS } from "@/server/import-limits";
import { loadXlsx } from "@/domain/xlsx";
import { exportData } from "@/server/io/export";
import { exportRecovery } from "@/server/io/recovery";
import { commit, preview, stageUpload } from "@/server/services/ingest";
import { countExportScope } from "@/server/services/export-model";
import { loadSnapshot } from "@/server/services/snapshot";
import { createDb } from "@/server/db/safe-db";
import { updateFields } from "@/server/services/records";
import { invariantReport } from "../../scripts/lib/invariants";
import { all, dataVersion, one, serviceCtx } from "../support/business-fixture";
import { type ExportFixture, seedExportDataset } from "../support/export-fixture";
import { ctxOf, dbOf, emptyBusinessTables } from "../support/read-fixture";

const owner = new Pool({ connectionString: inject("ownerUrl"), max: 2 });
const app = new Pool({ connectionString: inject("appUrl"), max: 3 });
const admin = serviceCtx(app, "admin");
let fx: ExportFixture;

beforeAll(async () => {
  fx = await seedExportDataset(owner, admin);
}, 300_000);
afterAll(async () => {
  await emptyBusinessTables(owner);
  await owner.query("DELETE FROM gtm.user_audit WHERE actor_user_id = $1", [admin.actor.userId]);
  await app.end();
  await owner.end();
});

const tablesOf = async (bytes: Uint8Array): Promise<EngineTable[]> => (await readTableRows(bytes, "gtm-export.xlsx")).map((t) => ({ ...t, mapping: new Map(t.mapping) as Map<number, string> }));

/** Runs `fn` while sampling RSS / heap every 10 ms; returns its result, the time and the peaks (MB). */
async function measured<T>(fn: () => Promise<T>): Promise<{ value: T; ms: number; peakRssMb: number; peakHeapMb: number; baseRssMb: number }> {
  const mb = (n: number) => Math.round(n / 1024 / 1024);
  const base = process.memoryUsage();
  let rss = base.rss;
  let heap = base.heapUsed;
  const timer = setInterval(() => {
    const m = process.memoryUsage();
    rss = Math.max(rss, m.rss);
    heap = Math.max(heap, m.heapUsed);
  }, 10);
  const t = performance.now();
  try {
    const value = await fn();
    const m = process.memoryUsage();
    return { value, ms: Math.round(performance.now() - t), peakRssMb: mb(Math.max(rss, m.rss)), peakHeapMb: mb(Math.max(heap, m.heapUsed)), baseRssMb: mb(base.rss) };
  } finally {
    clearInterval(timer);
  }
}

describe("AC-12 (D9 round trip) on the real-size synthetic dataset", () => {
  it("the fixture holds what the round trip must survive", async () => {
    const n = await one<Record<string, number>>(
      owner,
      `SELECT (SELECT count(*)::int FROM gtm.accounts) AS a, (SELECT count(*)::int FROM gtm.prospects) AS p, (SELECT count(*)::int FROM gtm.deals) AS d,
        (SELECT count(*)::int FROM gtm.accounts WHERE cardinality(locked_fields) > 0) AS locked,
        (SELECT count(*)::int FROM gtm.prospect_tags) AS ptags, (SELECT count(*)::int FROM gtm.account_aliases) AS aliases,
        (SELECT count(*)::int FROM gtm.timeline_events WHERE type = 'research') AS research, (SELECT count(*)::int FROM gtm.timeline_events WHERE type = 'note') AS notes,
        (SELECT count(*)::int FROM gtm.timeline_events WHERE type = 'field_conflict') AS conflicts`,
    );
    expect(n!.a).toBeGreaterThan(3_400);
    expect(n!.p).toBeGreaterThan(1_300);
    expect(n!.d).toBe(368);
    for (const k of ["locked", "ptags", "aliases", "research", "notes", "conflicts"]) expect(n![k], k).toBeGreaterThan(0);
    expect(fx.aliasAccountIds.length).toBeGreaterThanOrEqual(3);
    expect(await one(owner, "SELECT own_status, status <> own_status AS above, 'own_status' = ANY(locked_fields) AS locked FROM gtm.accounts WHERE id = $1", [fx.lowOwnStatusAccountId])).toEqual({ own_status: "Outreach", above: true, locked: true });
    expect(await one(owner, "SELECT notes LIKE '%Synthetic D18 note%' AS kept FROM gtm.accounts WHERE id = $1", [fx.d18AccountId])).toEqual({ kept: true });
    expect(await one(owner, "SELECT seniority FROM gtm.prospects WHERE id = $1", [fx.d19ProspectId])).toEqual({ seniority: "VP / Director / Head" });
  });

  it("export everything → reader → ingestAppExport: empty ChangeSet; time and memory within budget", async () => {
    const v0 = await dataVersion(owner);
    const run = await measured(() => exportData(admin, { type: "all" }));
    const file = run.value;
    expect(file.counts.accounts).toBeGreaterThan(3_400);
    const tables = await tablesOf(file.bytes);
    expect(isAppExport(tables)).toBe(true);
    const t0 = performance.now();
    const cs = ingestAppExport(tables, { snapshot: await loadSnapshot(createDb(app)), sourceLabel: "Import: gtm-export.xlsx" });
    const ingestMs = Math.round(performance.now() - t0);
    const nonEmpty = { accCreate: cs.accounts.create.length, accUpdate: cs.accounts.update.length, proCreate: cs.prospects.create.length, proUpdate: cs.prospects.update.length, merges: cs.merges.length, reviews: cs.reviews.create.length, events: cs.events.length, tags: cs.tags.add.length, aliases: cs.aliases.account.length + cs.aliases.prospect.length };
    expect(nonEmpty).toEqual({ accCreate: 0, accUpdate: 0, proCreate: 0, proUpdate: 0, merges: 0, reviews: 0, events: 0, tags: 0, aliases: 0 });
    expect(isEmptyChangeSet(cs)).toBe(true);
    expect(cs.summary).toMatchObject({ accountsMatched: file.counts.accounts, prospectsMatched: file.counts.prospects, accountsNew: 0, prospectsNew: 0, skipped: 0 });
    // Exporting writes no business data.
    expect(await dataVersion(owner)).toBe(v0);
    const rows = file.counts.accounts + file.counts.prospects + file.counts.deals;
    console.info(JSON.stringify({ event: "perf_export_data", rows, bytes: file.bytes.byteLength, ms: run.ms, baseRssMb: run.baseRssMb, peakRssMb: run.peakRssMb, peakHeapMb: run.peakHeapMb, reimportEngineMs: ingestMs, budgetMs: (EXPORT_MAX_DURATION_S * 1000) / 2 }));
    expect(run.ms).toBeLessThan((EXPORT_MAX_DURATION_S * 1000) / 2);
    // More rows than a research import may carry, within the app-export cap (user decision 27/12, C2).
    expect(rows).toBeGreaterThan(MAX_IMPORT_ROWS);
    expect(file.counts.accounts + file.counts.prospects).toBeLessThanOrEqual(MAX_APP_EXPORT_ROWS);
  }, 300_000);

  it("the full export through the real import (stage → preview → commit): recognised, nothing but the batch row written (C2)", async () => {
    const file = await exportData(admin, { type: "all" });
    const events = (await one<{ n: number }>(owner, "SELECT count(*)::int AS n FROM gtm.timeline_events"))!.n;
    const t0 = performance.now();
    const staged = await stageUpload(admin, { name: file.fileName, bytes: file.bytes });
    const stageMs = performance.now() - t0;
    expect(staged.mode).toBe("app-export");
    const t1 = performance.now();
    const summary = await preview(admin, staged.batchId);
    const previewMs = performance.now() - t1;
    expect(summary).toMatchObject({ mode: "app-export", accountsNew: 0, prospectsNew: 0, accountUpdates: 0, prospectUpdates: 0, conflicts: 0, researchNew: 0, reviewsNew: 0, skipped: 0 });
    const t2 = performance.now();
    expect((await commit(admin, staged.batchId, summary.previewId)).kind).toBe("committed");
    const commitMs = performance.now() - t2;
    expect(await one(owner, "SELECT count(*)::int AS n FROM gtm.timeline_events")).toEqual({ n: events });
    console.info(JSON.stringify({ event: "perf_full_export_reimport", rows: staged.rows, stageMs: Math.round(stageMs), previewMs: Math.round(previewMs), commitMs: Math.round(commitMs) }));
  }, 300_000);

  it("History cells keep the source workbook's line order (C3); the Notes field keeps its CRLF (C6)", async () => {
    const file = await exportData(admin, { type: "all" });
    const tables = await tablesOf(file.bytes);
    let checked = 0;
    for (const [sheet, keyCol] of [["Accounts", "Account key"], ["Prospects", "Prospect key"]] as const) {
      const tb = tables.find((x) => x.sheet === sheet)!;
      const k = tb.headers.indexOf(keyCol);
      const h = tb.headers.indexOf("History (dữ liệu khác nhau)");
      for (const r of tb.body) {
        const src = fx.sourceHistory.get(String(r[k]));
        if (!src) continue;
        const got = String(r[h] ?? "");
        // Lines added later (app activity) come after the source lines, never between them.
        expect(got === src || got.startsWith(`${src}\n`), `${sheet} history order`).toBe(true);
        if (src.includes("\n")) checked++;
      }
    }
    expect(checked).toBeGreaterThan(5);
    const accs = tables.find((x) => x.sheet === "Accounts")!;
    const notes = accs.body.map((r) => r[accs.headers.indexOf("Notes")]).filter((v): v is string => typeof v === "string" && v.includes("\r\n"));
    expect(notes).toContain("Synthetic notes line one\r\nline two");
  }, 120_000);

  it("the recovery file writes the merge log's \"Ngày chạy\" back as PY wrote it, same-minute rows in sheet order (C4)", async () => {
    const rec = await exportRecovery(admin);
    const wb = await loadXlsx(rec.bytes);
    const ws = wb.getWorksheet("Lịch sử gộp")!;
    const got: string[] = [];
    ws.eachRow((r, i) => {
      if (i > 1) got.push(`${String(r.getCell(1).value)}|${String(r.getCell(2).value)}`);
    });
    expect(got.slice(0, 3)).toEqual(fx.logRunAt.map((at, i) => `${at}|g5-merge-run-${i + 1}.xlsx`));
  }, 120_000);

  it("an edited export (one prospect's Status raised) changes only that prospect", async () => {
    const file = await exportData(admin, { type: "all" });
    const tables = await tablesOf(file.bytes);
    const pros = tables.find((t) => t.sheet === "Prospects")!;
    const st = pros.headers.indexOf("Status");
    const key = pros.headers.indexOf("Prospect key");
    const at = pros.body.findIndex((r) => r[st] === "Target");
    const row = pros.body[at]!.map((c, i) => (i === st ? "Outreach" : c));
    const edited = tables.map((t) => (t === pros ? { ...t, body: pros.body.map((r, i) => (i === at ? row : r)) } : t));
    const cs = ingestAppExport(edited, { snapshot: await loadSnapshot(createDb(app)), sourceLabel: "Import: edited.xlsx" });
    const target = await one<{ id: string }>(owner, "SELECT id FROM gtm.prospects WHERE prospect_key = $1", [row[key]]);
    expect(cs.prospects.update.map((u) => u.id)).toEqual([target!.id]);
    expect(cs.prospects.update[0]!.set).toMatchObject({ status: "Outreach" });
    expect(cs.accounts.create.length + cs.prospects.create.length + cs.merges.length + cs.reviews.create.length).toBe(0);
  }, 300_000);

  it("a scoped export (one tag) through the real import: recognised, nothing but the batch row written", async () => {
    const tag = await one<{ id: string }>(owner, "SELECT id FROM gtm.campaign_tags WHERE name = 'G5 Export Campaign'");
    const file = await exportData(admin, { type: "filter", query: `tags=${tag!.id}` });
    expect(file.counts.accounts).toBe(25);
    const events = (await one<{ n: number }>(owner, "SELECT count(*)::int AS n FROM gtm.timeline_events"))!.n;
    const staged = await stageUpload(admin, { name: file.fileName, bytes: file.bytes });
    expect(staged.mode).toBe("app-export");
    const summary = await preview(admin, staged.batchId);
    expect(summary).toMatchObject({ mode: "app-export", accountsNew: 0, prospectsNew: 0, accountUpdates: 0, prospectUpdates: 0, conflicts: 0, researchNew: 0, reviewsNew: 0 });
    expect((await commit(admin, staged.batchId, summary.previewId)).kind).toBe("committed");
    expect(await one(owner, "SELECT count(*)::int AS n FROM gtm.timeline_events")).toEqual({ n: events });
  }, 120_000);
});

describe("app-export staging keeps only what D9 reads (security review)", () => {
  it("Deals and an extra large sheet are neither counted nor stored in staged_rows", async () => {
    const tag = await one<{ id: string }>(owner, "SELECT id FROM gtm.campaign_tags WHERE name = 'G5 Export Campaign'");
    const file = await exportData(admin, { type: "filter", query: `tags=${tag!.id}` });
    const wb = await loadXlsx(file.bytes);
    const extra = wb.addWorksheet("Extra research");
    extra.addRow(["Company", "Country", "Notes"]);
    for (let i = 0; i < 6_000; i++) extra.addRow([`Extra Co ${i}`, "Vietnam", "x".repeat(200)]);
    const staged = await stageUpload(admin, { name: "with-extra.xlsx", bytes: new Uint8Array(await wb.xlsx.writeBuffer()) });
    expect(staged.mode).toBe("app-export");
    expect(staged.tables.map((x) => x.sheet)).toEqual(["Accounts", "Prospects"]);
    expect(staged.rows).toBe(file.counts.accounts + file.counts.prospects);
    const row = await one<{ sheets: string[]; rows: number; bytes: number }>(
      owner,
      "SELECT ARRAY(SELECT t->>'sheet' FROM jsonb_array_elements(staged_rows->'tables') t) AS sheets, rows_read AS rows, octet_length(staged_rows::text) AS bytes FROM gtm.import_batches WHERE id = $1",
      [staged.batchId],
    );
    expect(row).toMatchObject({ sheets: ["Accounts", "Prospects"], rows: file.counts.accounts + file.counts.prospects });
    expect(row!.bytes).toBeLessThan(200_000);
    await owner.query("DELETE FROM gtm.import_batches WHERE id = $1", [staged.batchId]);
  }, 120_000);
});

describe("export scopes and audit", () => {
  it("filter (with search text, in the body) and selected ids match the list's counts; prospects mode exports their accounts", async () => {
    const list = ctxOf(dbOf(app), "admin");
    const acc = await searchAccounts(list, { status: ["Meeting"], q: "a", pageSize: 1 });
    const c1 = await countExportScope(admin, { type: "filter", query: "status=Meeting", q: "a" });
    expect(c1.accounts).toBe(acc.total);
    const pro = await searchProspects(list, { status: ["Meeting"], pageSize: 1 });
    const c2 = await countExportScope(admin, { type: "filter", query: "mode=prospects&status=Meeting" });
    expect(c2.prospects).toBe(pro.total);
    const f2 = await exportData(admin, { type: "filter", query: "mode=prospects&status=Meeting" });
    expect(f2.counts).toEqual(c2);
    const ids = (await all<{ id: string }>(owner, "SELECT id FROM gtm.accounts ORDER BY seq LIMIT 3")).map((r) => r.id);
    const f3 = await exportData(admin, { type: "selected", mode: "accounts", ids });
    expect(f3.counts.accounts).toBe(3);
    await expect(countExportScope(admin, { type: "filter", query: "status=Nope" })).rejects.toThrow();
  });

  it("every export writes one audit row (who, when, kind, scope, counts) without any value; a viewer cannot export", async () => {
    // The test clock is fixed, so rows are told apart by id, not by time.
    const audit = () => all<{ id: string; action: string; target_label: string; detail: Record<string, unknown> }>(owner, "SELECT id, action, target_label, detail FROM gtm.user_audit WHERE actor_user_id = $1", [admin.actor.userId]);
    const seen = new Set((await audit()).map((r) => r.id));
    await exportData(admin, { type: "filter", query: "status=Meeting", q: "Synthetic" });
    const rec = await measured(() => exportRecovery(admin));
    console.info(JSON.stringify({ event: "perf_export_recovery", bytes: rec.value.bytes.byteLength, ms: rec.ms, peakRssMb: rec.peakRssMb, peakHeapMb: rec.peakHeapMb }));
    expect(rec.ms).toBeLessThan((EXPORT_MAX_DURATION_S * 1000) / 2);
    const rows = (await audit()).filter((r) => !seen.has(r.id));
    expect(rows.map((r) => r.action).sort()).toEqual(["export_data", "export_recovery"]);
    for (const r of rows) {
      expect(r.target_label).toMatch(/^(current filter|whole database) · \d+ accounts · \d+ prospects · \d+ deals$/);
      expect(Object.keys(r.detail).sort()).toEqual(["accounts", "deals", "prospects", "scope"]);
      expect(JSON.stringify(r)).not.toContain("Synthetic");
    }
    const viewer = serviceCtx(app, "viewer");
    await expect(exportData(viewer, { type: "all" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(exportRecovery(viewer)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(countExportScope(viewer, { type: "all" })).rejects.toMatchObject({ code: "FORBIDDEN" });
  }, 300_000);
});

describe("one export at a time per user (security S1)", () => {
  it("while the user's export lock is held, another export is BUSY; afterwards it runs; two parallel exports: one BUSY", async () => {
    const c = await owner.connect();
    try {
      await c.query("BEGIN");
      await c.query("SELECT pg_advisory_xact_lock($1, hashtext($2))", [0x67746d03, admin.actor.userId]);
      await expect(exportData(admin, { type: "all" })).rejects.toMatchObject({ code: "BUSY" });
      await expect(exportRecovery(admin)).rejects.toMatchObject({ code: "BUSY" });
      // Another admin is not blocked.
      const other = serviceCtx(app, "admin");
      expect((await exportData(other, { type: "selected", mode: "accounts", ids: [fx.lockedAccountId] })).counts.accounts).toBe(1);
      await c.query("ROLLBACK");
    } finally {
      c.release();
    }
    const both = await Promise.allSettled([exportData(admin, { type: "all" }), exportData(admin, { type: "all" })]);
    expect(both.filter((x) => x.status === "fulfilled").length).toBe(1);
    expect((both.find((x) => x.status === "rejected") as PromiseRejectedResult).reason).toMatchObject({ code: "BUSY" });
    expect((await exportData(admin, { type: "selected", mode: "accounts", ids: [fx.lockedAccountId] })).counts.accounts).toBe(1);
  }, 300_000);
});

describe("C0 control characters (C7)", () => {
  it("are stripped from imported cells and typed text; check-invariants counts any stored one", async () => {
    // CSV: a BEL inside a cell. xlsx: exceljs decodes the OOXML escape _x000B_ into a real control character.
    const csvStaged = await stageUpload(admin, { name: "c0.csv", bytes: new TextEncoder().encode("Company,Country,Notes\nG5 Ctrl Csv Co,Vietnam,bell\u0007 here\n") });
    await commit(admin, csvStaged.batchId, (await preview(admin, csvStaged.batchId)).previewId);
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet("Sheet1");
    ws.addRow(["Company", "Country", "Notes"]);
    ws.addRow(["G5 Ctrl_x000B_Xlsx Co", "Vietnam", "tab_x0001_here"]);
    const xlsxStaged = await stageUpload(admin, { name: "c0.xlsx", bytes: new Uint8Array(await wb.xlsx.writeBuffer()) });
    await commit(admin, xlsxStaged.batchId, (await preview(admin, xlsxStaged.batchId)).previewId);
    expect(await all(owner, "SELECT company, notes LIKE '%bell here%' OR notes LIKE '%tabhere%' AS notes FROM gtm.accounts WHERE company LIKE 'G5 Ctrl%' ORDER BY company")).toEqual([
      { company: "G5 Ctrl Csv Co", notes: true },
      { company: "G5 CtrlXlsx Co", notes: true },
    ]);
    await updateFields(admin, "account", fx.lockedAccountId, { city: "Ctrl\u0001City" });
    expect(await one(owner, "SELECT city FROM gtm.accounts WHERE id = $1", [fx.lockedAccountId])).toEqual({ city: "CtrlCity" });
    expect((await invariantReport(createDb(owner))).failures.control_characters).toBe(0);
    await owner.query("UPDATE gtm.accounts SET city = 'Bad' || chr(11) || 'City' WHERE id = $1", [fx.lockedAccountId]);
    expect((await invariantReport(createDb(owner))).failures.control_characters).toBe(1);
    await owner.query("UPDATE gtm.accounts SET city = 'CtrlCity' WHERE id = $1", [fx.lockedAccountId]);
  }, 120_000);
});
