// App-export re-import at the cap the user set on 27/12 (gate G5, C2; lowered from 20,000 to 10,000 at G6):
// 10,000 Accounts + Prospects rows (Deals not counted, D9 skips them) through the real
// upload path (stage → preview → commit) on the real-size synthetic snapshot.
// The file is the full export of that snapshot plus new accounts, each with one
// new prospect (new rows are the expensive case: PY's account matching and
// similar_accounts run for each). Budget per step: half of maxDuration (150 s).
// The zip guard (40 MB per entry, 80 MB total) must hold for such a file: the
// expanded size is printed. One row over the cap is refused. Synthetic data only.
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { ACC_COLS, PRO_COLS, PROSPECT_TAGS_COL } from "@/domain/fields";
import { checkZipExpansion, XLSX_LIMITS } from "@/domain/xlsx";
import { IMPORT_ENGINE_BUDGET_MS, MAX_APP_EXPORT_ROWS, MAX_UPLOAD_BYTES } from "@/server/import-limits";
import { dataSheets, dataSheetSpecs } from "@/server/io/export";
import { type XCell, workbookBytes } from "@/server/io/xlsx";
import { loadExportModel } from "@/server/services/export-model";
import { commit, preview, stageUpload } from "@/server/services/ingest";
import { isDomainError } from "@/domain/errors";
import { serviceCtx } from "../support/business-fixture";
import { seedExportDataset } from "../support/export-fixture";
import { emptyBusinessTables } from "../support/read-fixture";

const owner = new Pool({ connectionString: inject("ownerUrl"), max: 2 });
const app = new Pool({ connectionString: inject("appUrl"), max: 3 });
const admin = serviceCtx(app, "admin");

beforeAll(async () => {
  await seedExportDataset(owner, admin);
}, 300_000);
afterAll(async () => {
  await emptyBusinessTables(owner);
  await app.end();
  await owner.end();
});

/** The full export plus `extra` new accounts, each with one new prospect, as an .xlsx. */
async function appExportFile(target: number): Promise<{ bytes: Uint8Array; counted: number }> {
  const sheets = dataSheets(await loadExportModel(admin, { type: "all" }));
  const have = sheets.Accounts.length - 1 + sheets.Prospects.length - 1;
  const extra = Math.ceil((target - have) / 2);
  const acc = (i: number): XCell[] => {
    const v: Record<string, XCell> = { "Account key": `perf-export-${i}.example`, Company: `Perf Export Company ${i}`, Website: `perf-export-${i}.example`, Country: "Singapore", Region: "SEA", Segment: "Direct client", "Business line": "GEM", "Account type": "Direct client", Status: "Target", Outcome: "Not started" };
    return ACC_COLS.map((c) => v[c] ?? null);
  };
  const pro = (i: number): XCell[] => {
    const v: Record<string, XCell> = { "Prospect key": `p${i}@perf-export-${i}.example`, "Account key": `perf-export-${i}.example`, Company: `Perf Export Company ${i}`, "Full name": `Perf Person ${i}`, Email: `p${i}@perf-export-${i}.example`, Title: "Director", Seniority: "VP / Director / Head", Status: "Target", Outcome: "Not started" };
    return [...PRO_COLS.map((c) => v[c] ?? null), null];
  };
  let accounts = [...sheets.Accounts, ...Array.from({ length: extra }, (_, i) => acc(i))];
  const prospects = [...sheets.Prospects, ...Array.from({ length: extra }, (_, i) => pro(i))];
  // Exactly `target` counted rows.
  const over = accounts.length - 1 + prospects.length - 1 - target;
  if (over > 0) accounts = accounts.slice(0, accounts.length - over);
  expect(prospects[0]!.at(-1)).toBe(PROSPECT_TAGS_COL);
  const bytes = await workbookBytes(dataSheetSpecs({ Accounts: accounts, Prospects: prospects, Deals: sheets.Deals }), new Date());
  return { bytes, counted: accounts.length - 1 + prospects.length - 1 };
}

describe("app-export re-import at the 10,000-row cap (C2, user decisions 27/12)", () => {
  it("stage, preview and commit each stay under half of maxDuration; the zip guard holds; one row more is refused", async () => {
    const { bytes, counted } = await appExportFile(MAX_APP_EXPORT_ROWS);
    expect(counted).toBe(MAX_APP_EXPORT_ROWS);
    expect(bytes.byteLength).toBeLessThanOrEqual(MAX_UPLOAD_BYTES);
    const expanded = await checkZipExpansion(bytes);
    let t = performance.now();
    const staged = await stageUpload(admin, { name: "perf-export.xlsx", bytes });
    const stageMs = performance.now() - t;
    expect(staged.mode).toBe("app-export");
    t = performance.now();
    const summary = await preview(admin, staged.batchId);
    const previewMs = performance.now() - t;
    t = performance.now();
    const done = await commit(admin, staged.batchId, summary.previewId);
    const commitMs = performance.now() - t;
    expect(done.kind).toBe("committed");
    console.info(
      JSON.stringify({ event: "perf_app_export_import", counted, fileBytes: bytes.byteLength, expandedBytes: expanded, entryCap: XLSX_LIMITS.entryBytes, totalCap: XLSX_LIMITS.totalBytes, accountsNew: summary.accountsNew, prospectsNew: summary.prospectsNew, reviewsNew: summary.reviewsNew, stageMs: Math.round(stageMs), previewMs: Math.round(previewMs), commitMs: Math.round(commitMs), budgetMs: IMPORT_ENGINE_BUDGET_MS }),
    );
    expect(summary.accountsNew + summary.prospectsNew).toBeGreaterThan(5_000);
    for (const ms of [stageMs, previewMs, commitMs]) expect(ms).toBeLessThan(IMPORT_ENGINE_BUDGET_MS);
    const tooMany = await appExportFile(MAX_APP_EXPORT_ROWS + 1);
    expect(isDomainError(await stageUpload(admin, { name: "too-many.xlsx", bytes: tooMany.bytes }).catch((e: unknown) => e), "IMPORT_TOO_MANY_ROWS")).toBe(true);
  }, 900_000);
});
