// pnpm parity:recovery — P-9 (PLAN §5, gate G5), synthetic data only.
// A throwaway Postgres (embedded, or TEST_PG_OWNER_URL in CI) gets the real-size
// synthetic dataset plus app activity (tests/support/export-fixture.ts); the app
// writes the recovery file (server/io/recovery.ts) and the vendored gtm_merge.py
// (Python 3.9 oracle) takes over:
//   1. load    PY DB.__init__ reads the file (run_engine --mode=load-state) and
//              its state equals the app's: counts, then every column of every
//              account and prospect with the parity comparator rules
//              (compare-state sameValue: lists split, dates via todate, empty =
//              null; History as a set of lines), and every review row;
//   2. run     `gtm_merge.py --root=<dir>` with an empty Inbox: exits 0; accounts,
//              prospects, deals and pending reviews unchanged; "Lịch sử gộp" has
//              exactly one more row, "(bảo trì)" (PY 1193); Key phụ = account_aliases;
//   3. case b  a pending review answered "Yes" in the file is merged by PY
//              (matched by current key, 690-712);
//   4. case a  a pair answered "No" whose key changed afterwards (a website was
//              added: name|cc → domain) and that similar_accounts suggests again:
//              PY with --scan-existing keeps it "Giữ riêng", adds no "Chờ bạn
//              chọn" row for it, the pending count is unchanged.
// Output: counts and labels only (scripts/lib/diagnostics.ts). Temp files are
// removed at the end.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Pool } from "pg";
import { count, createDiagnostics, label } from "../../scripts/lib/diagnostics";
import { ACC_COLS, DEAL_FIELDS, PROSPECT_TAGS_COL, REVIEW_STATUS_KEPT_PREFIX, REVIEW_STATUS_MERGED_PREFIX, REVIEW_STATUS_PENDING } from "../../src/domain/fields";
import { ACCOUNT_FIELD_OF, HISTORY_COL, KEY_ALIAS_COL, PROSPECT_FIELD_OF, TAGS_COL } from "../../src/domain/engine/db";
import { loadXlsx } from "../../src/domain/xlsx";
import { exportRecovery } from "../../src/server/io/recovery";
import { commit, preview, stageUpload } from "../../src/server/services/ingest";
import { updateFields } from "../../src/server/services/records";
import { decide } from "../../src/server/services/review";
import { loadExportModel } from "../../src/server/services/export-model";
import type { ServiceCtx } from "../../src/server/services/context";
import { businessRestorePlan } from "../../scripts/lib/restore-sql";
import { serviceCtx } from "../support/business-fixture";
import { seedExportDataset } from "../support/export-fixture";
import { startTestDatabase } from "../support/test-db";
import { type InitialDump, type Typed, pyText } from "./engine/dump";
import { sameValue } from "./engine/compare-state";
import { type AppDeal, compareDeals } from "./engine/compare-deals";
import { type OracleMeta, assertOracleVersion, oraclePython, runOracle } from "./python";

const d = createDiagnostics();
const VENDOR = path.join(import.meta.dirname, "vendor/gtm_merge.py");
const failures: string[] = [];
const check = (name: string, ok: boolean, extra: Record<string, number> = {}) => {
  if (!ok) failures.push(name);
  d.line(ok ? "p9_ok" : "p9_fail", { check: label(name), ...Object.fromEntries(Object.entries(extra).map(([k, v]) => [k, count(v)])) });
};

type Counts = { accounts: number; prospects: number; deals: number; reviews: number; log: number; sources: number; excluded: number; orphanDeals: number };

function workbookCounts(file: string): Counts {
  return JSON.parse(runOracle(["--mode=workbook", `--file=${file}`])) as Counts;
}

function loadState(file: string, dir: string, today: string): InitialDump {
  const out = path.join(dir, `state-${Math.random().toString(36).slice(2)}.json`);
  runOracle(["--mode=load-state", `--workbook=${file}`, `--today=${today}`, `--out=${out}`]);
  return (JSON.parse(readFileSync(out, "utf8")) as { initial: InitialDump }).initial;
}

/** PY main on <root>/GTM_Prospect_Database.xlsx with an empty Inbox (exit code only; output is synthetic but not printed). */
function runPy(root: string, args: string[] = []): number {
  mkdirSync(path.join(root, "Inbox"), { recursive: true });
  const r = spawnSync(oraclePython(), [VENDOR, `--root=${root}`, ...args], { encoding: "utf8", env: { ...process.env, PYTHONIOENCODING: "utf-8", PYTHONDONTWRITEBYTECODE: "1" }, maxBuffer: 64 * 1024 * 1024 });
  return r.status ?? -1;
}

const pendingOf = (dump: InitialDump) => dump.reviews.filter((r) => pyText(r["Trạng thái"]) === REVIEW_STATUS_PENDING).length;
/** History lines in order (C3: compared as an ordered list). */
const lines = (t: string | null) => (t ?? "").split("\n").filter((x) => x);
const sameLines = (a: string[], b: readonly string[]) => a.length === b.length && a.every((l, i) => l === b[i]);

/** Step 1: PY's loaded state against the app's database, column by column. */
async function compareLoaded(ctx: ServiceCtx, owner: Pool, dump: InitialDump): Promise<void> {
  const m = await loadExportModel(ctx, { type: "all" }, { recovery: true });
  const s = m.snapshot;
  const pyAcc = new Map(dump.accounts.map((a) => [a.oldKey, a]));
  const pyPro = new Map(dump.prospects.map((p) => [p.oldKey, p]));
  check("accounts_count", dump.accounts.length === s.accounts.length, { py: dump.accounts.length, app: s.accounts.length });
  check("prospects_count", dump.prospects.length === s.prospects.length, { py: dump.prospects.length, app: s.prospects.length });
  const aliases = new Map<string, string[]>();
  for (const al of s.accountAliases) aliases.set(al.accountId, [...(aliases.get(al.accountId) ?? []), al.aliasKey]);
  const proCount = new Map<string, number>();
  for (const p of s.prospects) proCount.set(p.accountId, (proCount.get(p.accountId) ?? 0) + 1);
  const deals = new Map((await owner.query<{ account_id: string; n: number; v: string | null }>("SELECT account_id, count(*)::int AS n, sum(amount_usd)::text AS v FROM gtm.deals GROUP BY account_id")).rows.map((r) => [r.account_id, r]));
  const mismatch = new Map<string, number>();
  const miss = (cls: string) => mismatch.set(cls, (mismatch.get(cls) ?? 0) + 1);
  let compared = 0;
  const accById = new Map(s.accounts.map((a) => [a.id, a]));
  for (const a of s.accounts) {
    const py = pyAcc.get(a.key);
    if (!py) {
      miss("account_missing");
      continue;
    }
    const want: Record<string, string | null> = {};
    for (const [col, fid] of ACCOUNT_FIELD_OF) want[col] = (a.fields as Record<string, string | null>)[fid] ?? null;
    want.Status = a.status;
    want["Last touch"] = a.fields.own_last_touch ?? null;
    want.Sources = a.sources.join("; ");
    want["Data flag"] = a.dataFlags.join("; ");
    want[KEY_ALIAS_COL] = [...(aliases.get(a.id) ?? [])].join("; ");
    want[TAGS_COL] = a.tags.join("; ");
    want["# Prospects"] = String(proCount.get(a.id) ?? 0);
    want["# Sources"] = String(a.sources.length);
    want["# Deals"] = String(deals.get(a.id)?.n ?? 0);
    for (const col of ACC_COLS) {
      if (col === "Account key" || col === "Deal value USD" || col === HISTORY_COL) continue;
      compared++;
      if (!sameValue(col, pyText(py.cols[col] as Typed | undefined), want[col] ?? null)) miss(`account_${col.replace(/[^A-Za-z]+/g, "_").toLowerCase()}`);
    }
    const value = Number(pyText(py.cols["Deal value USD"] as Typed) ?? 0);
    if (Math.abs(value - Number(deals.get(a.id)?.v ?? 0)) > 0.005) miss("account_deal_value");
    if (!sameLines(lines(pyText(py.cols[HISTORY_COL] as Typed)), m.history.get(a.id) ?? [])) miss("account_history");
  }
  for (const p of s.prospects) {
    const py = pyPro.get(p.key);
    if (!py) {
      miss("prospect_missing");
      continue;
    }
    const acc = accById.get(p.accountId)!;
    const want: Record<string, string | null> = {};
    for (const [col, fid] of PROSPECT_FIELD_OF) want[col] = (p.fields as Record<string, string | null>)[fid] ?? null;
    want.Status = p.status;
    want.Sources = p.sources.join("; ");
    want["Data flag"] = p.dataFlags.join("; ");
    want[PROSPECT_TAGS_COL] = p.tags.join("; ");
    // DB.__init__ pops the prospect's "Account key" (its link, PY 432): the link is compared below instead.
    for (const [col, fid] of [["Company", "company"], ["Segment", "segment"], ["Country", "country"], ["Industry", "industry"], ["Business line", "business_line"]] as const) want[col] = acc.fields[fid] ?? null;
    for (const col of Object.keys(want)) {
      compared++;
      if (!sameValue(col, pyText(py.cols[col] as Typed | undefined), want[col] ?? null)) miss(`prospect_${col.replace(/[^A-Za-z]+/g, "_").toLowerCase()}`);
    }
    if (pyAcc.get(acc.key)?.id !== py.acc) miss("prospect_account_link");
    if (!sameLines(lines(pyText(py.cols[HISTORY_COL] as Typed)), m.history.get(`p:${p.id}`) ?? [])) miss("prospect_history");
  }
  // Reviews: one PY row per app review (superseded left out), same keys, wording and answer.
  const pyRows = new Set(dump.reviews.map((r) => [pyText(r["Loại"]), pyText(r["Key A"]), pyText(r["Key B"]), (pyText(r["Trạng thái"]) ?? "").replace(/ \(.*\)$/, ""), pyText(r["Gộp? (Yes/No)"]) ?? ""].join("\u0000")));
  for (const r of m.reviews) {
    const status = r.decision === "pending" ? REVIEW_STATUS_PENDING : r.decision === "yes" ? REVIEW_STATUS_MERGED_PREFIX : REVIEW_STATUS_KEPT_PREFIX;
    const k = [r.entity === "account" ? "Account" : "Prospect", r.keyA, r.keyB, status, r.decision === "pending" ? "" : r.decision === "yes" ? "Yes" : "No"].join("\u0000");
    if (!pyRows.has(k)) miss("review_row");
  }
  // Deals: every DEAL_COLS cell (C1).
  const dealRows = await owner.query<Record<string, string | null>>(`SELECT a.account_key, a.company, ${DEAL_FIELDS.map((f) => (f.kind === "date" || f.kind === "number" ? `d.${f.id}::text AS ${f.id}` : `d.${f.id}`)).join(", ")} FROM gtm.deals d JOIN gtm.accounts a ON a.id = d.account_id`);
  const appDeals: AppDeal[] = dealRows.rows.map((r) => ({ accountKey: String(r.account_key), company: r.company ?? null, fields: Object.fromEntries(DEAL_FIELDS.map((f) => [f.id, r[f.id] ?? null])) }));
  const dealCmp = compareDeals(dump.deals ?? [], appDeals);
  compared += dealCmp.compared;
  for (const [cls, n] of dealCmp.mismatches) mismatch.set(cls, n);
  check("deals_every_column", (dump.deals?.length ?? 0) === appDeals.length && dealCmp.mismatches.size === 0, { compared: dealCmp.compared });
  check("reviews_count", dump.reviews.length === m.reviews.length, { py: dump.reviews.length, app: m.reviews.length });
  check("reviews_pending", pendingOf(dump) === m.reviews.filter((r) => r.decision === "pending").length, { py: pendingOf(dump) });
  for (const [cls, n] of [...mismatch].sort()) d.line("p9_mismatch", { cls: label(cls), n: count(n) });
  check("fields_equal", mismatch.size === 0, { compared, classes: mismatch.size });
}

async function main(): Promise<number> {
  assertOracleVersion(JSON.parse(runOracle(["--mode=meta"])) as OracleMeta);
  const tmp = mkdtempSync(path.join(tmpdir(), "gtm-p9-"));
  const db = await startTestDatabase({ viaPooler: false });
  const owner = new Pool({ connectionString: db.ownerUrl, max: 2 });
  const app = new Pool({ connectionString: db.appUrl, max: 3 });
  try {
    const admin = serviceCtx(app, "admin");
    const t0 = performance.now();
    await seedExportDataset(owner, admin);
    d.line("p9_seeded", { ms: count(Math.round(performance.now() - t0)) });
    const today = new Date().toISOString().slice(0, 10);

    // ---- 1. load
    const root = path.join(tmp, "main");
    mkdirSync(root);
    const file = path.join(root, "GTM_Prospect_Database.xlsx");
    const rec = await exportRecovery(admin);
    writeFileSync(file, rec.bytes);
    const before = workbookCounts(file);
    check("deals_count", before.deals === rec.counts.deals && before.orphanDeals === 0, { py: before.deals, app: rec.counts.deals });
    const appSources = (await owner.query<{ kind: string; n: number }>("SELECT kind, count(*)::int AS n FROM gtm.sources GROUP BY kind")).rows;
    const nSrc = (k: string) => appSources.find((r) => r.kind === k)?.n ?? 0;
    check("sources_count", before.sources === nSrc("source") && before.excluded === nSrc("excluded"), { py: before.sources, excluded: before.excluded });
    const appLog = (await owner.query<{ n: number }>("SELECT count(*)::int AS n FROM gtm.import_batches WHERE status = 'committed' AND llm_source IS DISTINCT FROM 'migrate-excel'")).rows[0]!.n;
    check("merge_log_count", before.log === appLog, { py: before.log, app: appLog });
    const loaded = loadState(file, tmp, today);
    await compareLoaded(admin, owner, loaded);

    // ---- 2. run PY with an empty Inbox
    const caseB = path.join(tmp, "case-b");
    mkdirSync(caseB);
    writeFileSync(path.join(caseB, "GTM_Prospect_Database.xlsx"), rec.bytes);
    check("py_exit_0", runPy(root) === 0);
    const after = workbookCounts(file);
    const afterState = loadState(file, tmp, today);
    check("py_counts_unchanged", after.accounts === before.accounts && after.prospects === before.prospects && after.deals === before.deals, { accounts: after.accounts, prospects: after.prospects, deals: after.deals });
    check("py_pending_unchanged", pendingOf(afterState) === pendingOf(loaded), { pending: pendingOf(afterState) });
    // PY writes Excel tables; loadXlsx drops the table parts exceljs 4.4.0 cannot resolve (src/domain/xlsx.ts).
    const wbOut = await loadXlsx(new Uint8Array(readFileSync(file)));
    const logSheet = wbOut.getWorksheet("Lịch sử gộp")!;
    const logFiles: string[] = [];
    logSheet.eachRow((r, i) => {
      if (i > 1) logFiles.push(String(r.getCell(2).value ?? ""));
    });
    check("py_log_one_maintenance_row", after.log === before.log + 1 && logFiles.at(-1) === "(bảo trì)", { before: before.log, after: after.log });
    const aliasRows = (await owner.query<{ account_key: string; aliases: string }>("SELECT a.account_key, string_agg(al.alias_key, '; ' ORDER BY al.alias_key) AS aliases FROM gtm.account_aliases al JOIN gtm.accounts a ON a.id = al.account_id GROUP BY a.account_key")).rows;
    const pyAlias = new Map(afterState.accounts.map((a) => [a.oldKey, pyText(a.cols[KEY_ALIAS_COL] as Typed)]));
    const aliasBad = aliasRows.filter((r) => !sameValue(KEY_ALIAS_COL, pyAlias.get(r.account_key) ?? null, r.aliases)).length;
    const pyWithAlias = afterState.accounts.filter((a) => (pyText(a.cols[KEY_ALIAS_COL] as Typed) ?? "") !== "").length;
    check("py_key_alias_matches_account_aliases", aliasRows.length > 0 && aliasBad === 0 && pyWithAlias === aliasRows.length, { accountsWithAliases: aliasRows.length, mismatches: aliasBad });

    // ---- 3. case (b): a pending review answered Yes in Excel is merged by PY
    const fileB = path.join(caseB, "GTM_Prospect_Database.xlsx");
    const wbB = await loadXlsx(new Uint8Array(readFileSync(fileB)));
    const rv = wbB.getWorksheet("Cần kiểm tra")!;
    const hdr = (rv.getRow(1).values as unknown[]).map((v) => String(v ?? ""));
    const col = (name: string) => hdr.indexOf(name);
    let answered: number | null = null;
    rv.eachRow((r, i) => {
      if (i > 1 && answered === null && r.getCell(col("Loại")).value === "Account" && r.getCell(col("Trạng thái")).value === REVIEW_STATUS_PENDING) {
        r.getCell(col("Gộp? (Yes/No)")).value = "Yes";
        answered = i;
      }
    });
    writeFileSync(fileB, new Uint8Array(await wbB.xlsx.writeBuffer()));
    check("case_b_py_exit_0", answered !== null && runPy(caseB) === 0);
    const bState = loadState(fileB, tmp, today);
    const merged = bState.reviews.filter((r) => (pyText(r["Trạng thái"]) ?? "").startsWith(REVIEW_STATUS_MERGED_PREFIX)).length;
    const mergedBefore = loaded.reviews.filter((r) => (pyText(r["Trạng thái"]) ?? "").startsWith(REVIEW_STATUS_MERGED_PREFIX)).length;
    check("case_b_yes_merged", bState.accounts.length === loaded.accounts.length - 1 && merged === mergedBefore + 1 && pendingOf(bState) === pendingOf(loaded) - 1, { accounts: bState.accounts.length, merged });

    // ---- 4. case (a): a "No" pair whose key changed since detection, suggested again by --scan-existing
    await owner.query(businessRestorePlan().truncate);
    const staged = await stageUpload(admin, { name: "p9-pair.csv", bytes: new TextEncoder().encode("Company,Country\nG5 Pairco,Vietnam\nG5 Pairco Labs,Vietnam\n") });
    const sum = await preview(admin, staged.batchId);
    await commit(admin, staged.batchId, sum.previewId);
    const pair = (await owner.query<{ id: string; a: string; a_key: string; b_key: string }>("SELECT id, a_account_id AS a, a_key, b_key FROM gtm.merge_reviews WHERE decision = 'pending' AND kind = 'account'")).rows;
    check("case_a_pair_detected", pair.length === 1, { pending: pair.length });
    if (pair.length !== 1) return 1;
    await decide(admin, pair[0]!.id, "no");
    await updateFields(admin, "account", pair[0]!.a, { website: "pairco-g5.example" });
    const keyNow = (await owner.query<{ k: string }>("SELECT account_key AS k FROM gtm.accounts WHERE id = $1", [pair[0]!.a])).rows[0]!.k;
    check("case_a_key_changed", keyNow !== pair[0]!.a_key);
    const caseA = path.join(tmp, "case-a");
    mkdirSync(caseA);
    const fileA = path.join(caseA, "GTM_Prospect_Database.xlsx");
    writeFileSync(fileA, (await exportRecovery(admin)).bytes);
    const aBefore = loadState(fileA, tmp, today);
    check("case_a_py_exit_0", runPy(caseA, ["--scan-existing"]) === 0);
    const aAfter = loadState(fileA, tmp, today);
    const keys = new Set([keyNow, pair[0]!.b_key]);
    const rowsForPair = aAfter.reviews.filter((r) => keys.has(pyText(r["Key A"]) ?? "") && keys.has(pyText(r["Key B"]) ?? ""));
    check(
      "case_a_still_kept_apart",
      rowsForPair.length === 1 && (pyText(rowsForPair[0]!["Trạng thái"]) ?? "").startsWith(REVIEW_STATUS_KEPT_PREFIX) && pendingOf(aAfter) === pendingOf(aBefore),
      { rowsForPair: rowsForPair.length, pendingBefore: pendingOf(aBefore), pendingAfter: pendingOf(aAfter) },
    );
    d.line("p9_result", { ok: label(failures.length ? "fail" : "pass"), failures: count(failures.length) });
    return failures.length ? 1 : 0;
  } finally {
    await app.end();
    await owner.end();
    await db.stop();
    rmSync(tmp, { recursive: true, force: true });
    d.line("p9_tmp_deleted", { ok: count(1) });
  }
}

main().then(
  (code) => process.exit(code),
  (e: unknown) => {
    createDiagnostics().error("p9_failed", e);
    process.exit(1);
  },
);
