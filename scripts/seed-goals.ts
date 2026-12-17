// pnpm seed-goals --target <local|production> [--year 2027]
// Seeds the draft goals of SPEC §3.8 (scripts/lib/seed-goals-core.ts). Existing
// rows are left untouched, so running it again is safe. Production: owner role
// through the direct host (scripts/lib/target-db.ts) and you retype the database
// name; the result goes to ~/GTM-evidence/.
import { writeEvidence } from "./lib/evidence";
import { confirmDatabase } from "./lib/prompt";
import { DRAFT_YEAR, seedGoals } from "./lib/seed-goals-core";
import { openTarget } from "./lib/target-db";

async function main() {
  const argv = process.argv.slice(2);
  if (!argv.includes("--target")) throw new Error("Usage: pnpm seed-goals --target <local|production> [--year 2027]");
  const i = argv.indexOf("--year");
  const year = i === -1 ? DRAFT_YEAR : Number(argv[i + 1]);
  if (!Number.isInteger(year) || year < 2000 || year > 2100) throw new Error("--year must be a year such as 2027.");
  const target = openTarget(argv);
  try {
    if (target.kind === "production") await confirmDatabase(target.database);
    const r = await seedGoals(target.pool, year);
    const line = `seed-goals ${year}: inserted ${r.inserted} of ${r.total} draft rows (existing rows unchanged).`;
    console.log(line);
    if (target.kind === "production") console.log(`Evidence saved to ${writeEvidence("seed-goals", [line])}`);
  } finally {
    await target.pool.end();
  }
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : "seed-goals failed.");
  process.exit(1);
});
