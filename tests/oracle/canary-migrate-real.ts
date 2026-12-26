// pnpm migrate:canary — B-4 for the real migrate-excel dry run (PII touchpoint b,
// gate G3): runs scripts/migrate-dry-run-real.ts on a marker fixture (the
// synthetic workbook with marker strings in company, website, email, phone,
// name and notes cells, plus a History line and a review label carrying a marker)
// and fails when a marker reaches stdout, stderr or an evidence file, when the
// temporary Postgres directory survives, or when the run did not get through
// preflight, load and self-checks. Must pass before the real dry run.
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { generateDataset } from "../../scripts/lib/synthetic/dataset";
import { syntheticWorkbookBuffer } from "../../scripts/lib/synthetic/workbook";
import { MARKER, MARKERS, runCanary } from "../support/pii-canary";

const ROOT = path.resolve(import.meta.dirname, "../..");

async function main(): Promise<number> {
  const dir = mkdtempSync(path.join(tmpdir(), "gtm-canary-migrate-"));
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
    const run = await runCanary({ command: path.join(ROOT, "node_modules/.bin/tsx"), args: ["scripts/migrate-dry-run-real.ts"], cwd: ROOT, env: { ...process.env, GTM_ORACLE_REAL_DIR: dir } });
    const tmpLeft = existsSync(path.join(dir, "tmp")) ? readdirSync(path.join(dir, "tmp")).length : 0;
    const ran = /^preflight_total blocking=0$/m.test(run.stdout) && /^loaded name=accounts n=\d+$/m.test(run.stdout) && /^result ok=(pass|fail) dryRun=yes$/m.test(run.stdout) && /^tmp_deleted gone=yes/m.test(run.stdout);
    const evidence = run.evidenceFiles.some((f) => f.startsWith("migrate-real-dry-run-"));
    console.log(`migrate_canary exit=${run.code} leaks=${run.leaks.length} ran=${ran ? "yes" : "no"} evidence=${evidence ? "yes" : "no"} tmp_left=${tmpLeft}`);
    for (const l of run.leaks) console.log(`leak where=${l.where.replace(/[^a-z0-9:._-]/gi, "_")}`);
    return run.leaks.length === 0 && ran && evidence && tmpLeft === 0 ? 0 : 1;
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
