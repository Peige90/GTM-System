// pnpm parity:canary — B-4 for parity:real: runs `parity-engine.ts --real` on a
// marker fixture (the synthetic workbook with marker strings in company, email,
// phone and notes cells, plus a marker inbox file) with value mismatches forced
// (GTM_PARITY_CANARY_PERTURB), and fails when a marker reaches stdout, stderr or
// any evidence file, when the run's temp dir survives, or when the run does not
// report mismatches (the printer's paths must have run). Must pass before the
// first run on real data (build plan G2). Needs the Python oracle.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { generateDataset } from "../../scripts/lib/synthetic/dataset";
import { syntheticWorkbookBuffer } from "../../scripts/lib/synthetic/workbook";
import { MARKER, MARKERS, canaryRows, runCanary } from "../support/pii-canary";

const ROOT = path.resolve(import.meta.dirname, "../..");

async function main(): Promise<number> {
  const dir = mkdtempSync(path.join(tmpdir(), "gtm-canary-real-"));
  try {
    const ds = generateDataset({ seed: 20261217, today: "2027-03-15" });
    ds.accounts.slice(0, 40).forEach((a, i) => {
      a.company = i % 2 ? `${MARKER} Holdings ${i}` : `${MARKERS[1]} ${i}`;
      a.notes = `Met at expo; contact ${MARKERS[2]} about ${MARKER}`;
      if (i % 3 === 0) a.website = `${MARKER.toLowerCase()}-${i}.example`;
    });
    ds.prospects.slice(0, 40).forEach((p, i) => {
      p.email = i === 0 ? MARKERS[2] : `${MARKER.toLowerCase()}${i}@example.invalid`;
      p.phone = MARKERS[3];
      p.fullName = `${MARKER} Person ${i}`;
    });
    writeFileSync(path.join(dir, "GTM_Prospect_Database.xlsx"), await syntheticWorkbookBuffer(ds));
    mkdirSync(path.join(dir, "Inbox"));
    const rows = canaryRows(8);
    const head = Object.keys(rows[0]!);
    writeFileSync(path.join(dir, "Inbox", `${MARKER}.csv`), [head.join(","), ...rows.map((r) => head.map((h) => `"${(r[h] ?? "").replace(/"/g, '""')}"`).join(","))].join("\n"));

    const run = await runCanary({
      command: path.join(ROOT, "node_modules/.bin/tsx"),
      args: ["tests/oracle/parity-engine.ts", "--real", "--accept-new-source", "--show-row", "2"],
      cwd: ROOT,
      env: { ...process.env, GTM_ORACLE_REAL_DIR: dir, GTM_PARITY_CANARY_PERTURB: "1" },
    });
    const tmpLeft = existsSync(path.join(dir, "tmp")) ? readdirSync(path.join(dir, "tmp")).length : 0;
    const printed = /^mismatch cls=/m.test(run.stdout) && /^parity_engine mode=real/m.test(run.stdout);
    const evidence = run.evidenceFiles.some((f) => f.startsWith("parity-real-"));
    // --show-row writes values on purpose, to that one file only (mode 600, for the user to open).
    const showRow = run.evidenceFiles.includes("show-row-2.txt");
    const leaks = run.leaks.filter((l) => l.where !== "file:show-row-2.txt");
    console.log(
      `parity_canary exit=${run.code} leaks=${leaks.length} mismatch_lines=${printed ? "yes" : "no"} evidence=${evidence ? "yes" : "no"} show_row_file=${showRow ? "yes" : "no"} tmp_left=${tmpLeft} files=${run.evidenceFiles.length}`,
    );
    for (const l of leaks) console.log(`leak where=${l.where.replace(/[^a-z0-9:._-]/gi, "_")}`);
    return leaks.length === 0 && printed && evidence && showRow && tmpLeft === 0 && run.code === 1 ? 0 : 1;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

main().then(
  (c) => process.exit(c),
  (e: unknown) => {
    console.error(e instanceof Error ? e.name : "Error");
    process.exit(1);
  },
);
