// pnpm parity:workbook-load
// Build plan G1 (G0b review, change 8): the synthetic 6-sheet workbook
// (scripts/lib/synthetic/workbook.ts) loads under the vendored PY DB.__init__,
// and the counts PY sees match tests/oracle/synthetic/expected-counts.json.
// Output: counts and labels only (redacting diagnostics printer).
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { count, createDiagnostics, label } from "../../scripts/lib/diagnostics";
import { generateDataset } from "../../scripts/lib/synthetic/dataset";
import { syntheticWorkbookBuffer } from "../../scripts/lib/synthetic/workbook";
import { type OracleMeta, assertOracleVersion, runOracle } from "./python";

type Expected = {
  seed: number;
  today: string;
  counts: { accounts: number; prospects: number; deals: number };
  workbook: { dataRows: Record<string, number>; sources: { source: number; excluded: number } };
};

async function main(): Promise<number> {
  const d = createDiagnostics();
  assertOracleVersion(JSON.parse(runOracle(["--mode=meta"])) as OracleMeta);
  const expected = JSON.parse(readFileSync(path.join(import.meta.dirname, "synthetic/expected-counts.json"), "utf8")) as Expected;
  const tmp = mkdtempSync(path.join(tmpdir(), "gtm-wb-load-"));
  try {
    const file = path.join(tmp, "synthetic.xlsx");
    writeFileSync(file, await syntheticWorkbookBuffer(generateDataset({ seed: expected.seed, today: expected.today })));
    const got = JSON.parse(runOracle(["--mode=workbook", `--file=${file}`])) as Record<string, number>;
    const want: Record<string, number> = {
      accounts: expected.counts.accounts,
      prospects: expected.counts.prospects,
      deals: expected.counts.deals,
      reviews: expected.workbook.dataRows["Cần kiểm tra"]!,
      log: expected.workbook.dataRows["Lịch sử gộp"]!,
      sources: expected.workbook.sources.source,
      excluded: expected.workbook.sources.excluded,
      orphanDeals: 0,
    };
    let bad = 0;
    for (const [k, v] of Object.entries(want)) {
      const ok = got[k] === v;
      if (!ok) bad++;
      d.line(ok ? "count_ok" : "count_mismatch", { what: label(k.toLowerCase()), py: count(got[k] ?? -1), expected: count(v) });
    }
    d.line("workbook_load", { checks: count(Object.keys(want).length), mismatches: count(bad) });
    return bad === 0 ? 0 : 1;
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

main().then(
  (code) => process.exit(code),
  (e: unknown) => {
    createDiagnostics().error("workbook_load_failed", e);
    process.exit(1);
  },
);
