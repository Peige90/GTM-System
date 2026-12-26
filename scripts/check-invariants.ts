// pnpm check-invariants [--target production] — PLAN M2.6d / M3b, on its own:
// rollup (status, last touch) = rollup(), no orphan rows, no duplicate keys, no
// alias on another record's live value; stale stored keys are counted, not
// failed. Read-only transaction; counts only. Exit 0 = pass, 3 = a failure.
import { count, createDiagnostics, label } from "./lib/diagnostics";
import { invariantReport } from "./lib/invariants";
import { printCounts } from "./lib/migrate-excel-core";
import { openTarget } from "./lib/target-db";
import { createDb } from "../src/server/db/safe-db";

async function main(): Promise<number> {
  const target = openTarget(process.argv.slice(2));
  const d = createDiagnostics({ evidenceName: target.kind === "production" ? "check-invariants" : undefined });
  try {
    const r = await createDb(target.pool).transaction(async (tx) => invariantReport(tx), { accessMode: "read only" });
    printCounts(d, "invariant", r.failures, { count, label });
    printCounts(d, "info", r.counts, { count, label });
    d.line("result", { ok: label(r.ok ? "pass" : "fail") });
    d.saveEvidence();
    return r.ok ? 0 : 3;
  } finally {
    await target.pool.end();
  }
}

main().then(
  (c) => {
    process.exitCode = c;
  },
  (e: unknown) => {
    createDiagnostics().error("check_invariants_failed", e);
    process.exitCode = 1;
  },
);
