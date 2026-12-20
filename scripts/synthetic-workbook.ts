// pnpm synthetic:workbook --out <file.xlsx> [--today YYYY-MM-DD] [--seed N]
// Writes the synthetic 6-sheet workbook (scripts/lib/synthetic/workbook.ts) for
// local migrate/oracle tests. Never reads real data. Prints counts and the rows digest.
import { writeFileSync } from "node:fs";
import { generateDataset } from "./lib/synthetic/dataset";
import { readWorkbookGrids, rowsDigest, syntheticWorkbookBuffer } from "./lib/synthetic/workbook";
import { isIsoDate } from "../src/domain/time";

function flag(argv: string[], name: string): string | undefined {
  const i = argv.indexOf(name);
  return i === -1 ? undefined : argv[i + 1];
}

async function main() {
  const argv = process.argv.slice(2);
  const out = flag(argv, "--out");
  if (!out || !out.endsWith(".xlsx")) throw new Error("Usage: synthetic:workbook --out <file.xlsx> [--today YYYY-MM-DD] [--seed N]");
  const day = flag(argv, "--today") ?? "2027-03-15";
  if (!isIsoDate(day)) throw new Error("--today must be YYYY-MM-DD.");
  const seed = Number(flag(argv, "--seed") ?? 20261217);
  const buf = await syntheticWorkbookBuffer(generateDataset({ seed, today: day }));
  writeFileSync(out, buf, { mode: 0o644 });
  const grids = await readWorkbookGrids(buf);
  for (const [name, rows] of Object.entries(grids)) console.log(`  ${name}: ${rows.length} rows`);
  console.log(`rowsDigest ${rowsDigest(grids)}`);
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : "synthetic:workbook failed.");
  process.exit(1);
});
