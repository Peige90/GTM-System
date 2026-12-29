// pnpm migrate-excel (PLAN M2, D10) — one-time load of the Excel workbook.
//   --file <path>              the workbook (PLAN §1 pin: SHA-256 must match unless --accept-new-source)
//   --synthetic                the synthetic 6-sheet workbook instead (counts and digest of
//                              tests/oracle/synthetic/expected-counts.json); never real data
//   --dry-run                  everything in one transaction, rolled back; prints counts
//   --target <local|production>  production: needs the G-PII decision and a fresh, signed
//                              check:db --pre-pii PASS for that database (scripts/lib/pii-gate.ts),
//                              then takes a production backup (pnpm backup:now) before loading;
//                              no backup key or a failed backup ⇒ refused, nothing loaded (G6)
//   --reset --confirm          empties the business tables first; local/test databases only,
//                              never with --target production
// Output: counts and code labels only (scripts/lib/diagnostics.ts); evidence in ~/GTM-evidence.
// Exit 0 = loaded (or dry run passed), 1 = error, 2 = preflight found blocking counts, 3 = a self-check failed,
// 4 = a replication slot/publication/subscription appeared during the load (treat the data as exposed).
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { count, createDiagnostics, label } from "./lib/diagnostics";
import { readEnvironmentLabel } from "./lib/migrate";
import { PINNED_COUNTS, PINNED_WORKBOOK_SHA, blockingCount, migrateWorkbook, preflight, printCounts, readWorkbook } from "./lib/migrate-excel-core";
import { assertPiiGate } from "./lib/pii-gate";
import { NEON_PLATFORM_OBJECTS, replicationExtras } from "./lib/pre-pii";
import { backupBeforeLoad, productionBackup } from "./lib/production-backup";
import { generateDataset } from "./lib/synthetic/dataset";
import { readWorkbookGrids, rowsDigest, syntheticWorkbookBuffer } from "./lib/synthetic/workbook";
import { openTarget } from "./lib/target-db";
import { resolveTimezone } from "../src/domain/time";

const has = (argv: string[], f: string) => argv.includes(f);
const value = (argv: string[], f: string) => (argv.includes(f) ? argv[argv.indexOf(f) + 1] : undefined);

async function main(argv: string[]): Promise<number> {
  const synthetic = has(argv, "--synthetic");
  const file = value(argv, "--file");
  const dryRun = has(argv, "--dry-run");
  const reset = has(argv, "--reset");
  if (!synthetic && !file) throw new Error("Usage: pnpm migrate-excel (--file <workbook.xlsx> | --synthetic) [--dry-run] [--target local|production] [--reset --confirm] [--accept-new-source]");
  if (reset && !has(argv, "--confirm")) throw new Error("--reset needs --confirm.");
  const d = createDiagnostics({ evidenceName: synthetic ? undefined : "migrate-excel" });

  let buf: Uint8Array;
  let expected: Record<string, number> | undefined;
  if (synthetic) {
    const ec = JSON.parse(readFileSync(path.join(import.meta.dirname, "../tests/oracle/synthetic/expected-counts.json"), "utf8")) as { seed: number; today: string; counts: Record<string, number>; workbook: { rowsDigest: string; reviewRows: { pendingResolvable: number } } };
    buf = await syntheticWorkbookBuffer(generateDataset({ seed: ec.seed, today: ec.today }));
    if (rowsDigest(await readWorkbookGrids(Buffer.from(buf))) !== ec.workbook.rowsDigest) throw Object.assign(new Error("synthetic workbook digest differs from expected-counts.json"), { code: "SOURCE_MISMATCH" });
    expected = { accounts: ec.counts.accounts!, prospects: ec.counts.prospects!, deals: ec.counts.deals!, dealsWithoutId: ec.counts.dealsWithoutId!, pendingReviews: ec.workbook.reviewRows.pendingResolvable, tags: ec.counts.tags!, fieldConflicts: ec.counts.fieldConflicts!, batches: 1 };
    d.line("source", { kind: label("synthetic"), digest: label("match") });
  } else {
    buf = readFileSync(file!);
    const sha = createHash("sha256").update(buf).digest("hex");
    const pinned = sha === PINNED_WORKBOOK_SHA;
    if (!pinned && !has(argv, "--accept-new-source")) throw Object.assign(new Error("workbook differs from the PLAN §1 pin"), { code: "SOURCE_MISMATCH" });
    expected = pinned ? { ...PINNED_COUNTS } : undefined;
    d.line("source", { kind: label("file"), sha: label(pinned ? "match" : "accepted_new") });
  }

  const wb = await readWorkbook(buf);
  const pre = preflight(wb);
  printCounts(d, "preflight", pre, { count, label });
  if (blockingCount(pre) > 0) {
    d.line("stopped", { reason: label("preflight_blocking"), blocking: count(blockingCount(pre)) });
    d.saveEvidence();
    return 2;
  }

  const target = openTarget(argv);
  try {
    if (target.kind === "production") {
      if (reset) throw new Error("--reset is never allowed with --target production.");
      assertPiiGate({ host: target.env.directHost, database: target.database });
    }
    const env = await readEnvironmentLabel(target.pool);
    const want = target.kind === "production" ? ["production"] : ["local", "test"];
    if (!env || !want.includes(env)) throw Object.assign(new Error(`app_meta.environment is ${env ?? "(empty)"}; refusing.`), { code: "ENVIRONMENT_REFUSED" });
    // Backup right before the load (PLAN M7.4); a dry run writes nothing, so it needs none.
    if (target.kind === "production" && !dryRun) {
      const prod = target.env;
      await backupBeforeLoad({ runBackup: () => productionBackup(prod) });
      d.line("backup", { before_load: label("ok") });
    }
    const client = await target.pool.connect();
    try {
      if (reset && env !== "local" && env !== "test") throw Object.assign(new Error("--reset only runs on local or test databases."), { code: "ENVIRONMENT_REFUSED" });
      // Replication guard (security review 29/12, H1): no slot, publication or subscription (other than Neon's
      // own physical slots) may exist right before the load or right after COMMIT. It cannot see a slot created
      // and dropped during the load, and under G-PII ACCEPT-RISK the leaked owner password reads all data anyway.
      const sqlOf = async <T,>(text: string) => (await client.query(text)).rows as T[];
      const allowedSlots = target.kind === "production" ? (NEON_PLATFORM_OBJECTS["replication slots"] ?? []) : [];
      const before = await replicationExtras(sqlOf, allowedSlots);
      if (before.length) throw new Error(`Refusing to write customer data: replication objects appeared since check:db --pre-pii: ${before.join("; ")}`);
      d.line("replication_guard", { before_load: label("ok_none_present") });
      const r = await migrateWorkbook(client, wb, { expected, dryRun, reset, at: new Date(), tz: resolveTimezone(process.env.APP_TIMEZONE), markerNote: target.kind === "production" ? "migrate-excel (production, G-PII recorded)" : "migrate-excel" });
      printCounts(d, "loaded", r.counts, { count, label });
      printCounts(d, "normalization", r.normalization, { count, label });
      printCounts(d, "check_failed", Object.fromEntries(Object.entries(r.checks).filter(([, v]) => v)), { count, label });
      d.line("result", { ok: label(r.ok ? "pass" : "fail"), dryRun: label(dryRun ? "yes" : "no"), committed: label(!dryRun && r.ok ? "yes" : "no") });
      const after = await replicationExtras(sqlOf, allowedSlots);
      if (after.length) {
        d.line("replication_guard", { after_load: label("failed"), objects: count(after.length) });
        d.saveEvidence();
        console.error(`REPLICATION OBJECTS APPEARED DURING THE LOAD: ${after.join("; ")}. Treat the loaded customer data as exposed: follow docs/operations.md (incident) before anything else.`);
        return 4;
      }
      d.line("replication_guard", { after_load: label("ok_no_persisting_slot") });
      d.saveEvidence();
      return r.ok ? 0 : 3;
    } finally {
      client.release();
    }
  } finally {
    await target.pool.end();
  }
}

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (e: unknown) => {
    createDiagnostics().error("migrate_excel_failed", e);
    // Only this script's own messages are printed (they never carry data); anything else stays class + code.
    if (e instanceof Error && /^(Usage:|--|gtm\.accounts|app_meta|Refusing|workbook differs|synthetic workbook)/.test(e.message)) console.error(e.message);
    process.exitCode = 1;
  },
);
