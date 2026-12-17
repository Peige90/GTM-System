// pnpm seed:synthetic [--today YYYY-MM-DD] [--seed N] [--reset --confirm]
// Loads the synthetic real-size dataset (scripts/lib/synthetic/dataset.ts) into
// the LOCAL database (GTM_LOCAL_DATABASE_URL, localhost only, label local/test).
// There is no --target production. Never reads real data.
// --reset --confirm empties every business table first (local/test label only).
import { assertSeedableDatabase, loadDataset } from "./lib/synthetic/load";
import { datasetCounts, generateDataset } from "./lib/synthetic/dataset";
import { businessRestorePlan } from "./lib/restore-sql";
import { openTarget } from "./lib/target-db";
import { isIsoDate, systemClock, today } from "../src/domain/time";

function flag(argv: string[], name: string): string | undefined {
  const i = argv.indexOf(name);
  if (i === -1) return undefined;
  const v = argv[i + 1];
  if (!v || v.startsWith("--")) throw new Error(`${name} needs a value.`);
  return v;
}

async function main() {
  const argv = process.argv.slice(2);
  if (argv.includes("--target")) throw new Error("seed:synthetic only writes the local database; it has no --target.");
  const day = flag(argv, "--today") ?? today(systemClock, process.env.APP_TIMEZONE || undefined);
  if (!isIsoDate(day)) throw new Error("--today must be YYYY-MM-DD.");
  const seed = Number(flag(argv, "--seed") ?? 20261217);
  if (!Number.isInteger(seed)) throw new Error("--seed must be an integer.");
  const reset = argv.includes("--reset");
  if (reset && !argv.includes("--confirm")) throw new Error("--reset empties every business table: add --confirm.");

  const target = openTarget([]);
  const client = await target.pool.connect();
  try {
    await client.query("BEGIN");
    if (reset) {
      const { rows } = await client.query<{ environment: string | null }>("SELECT environment FROM gtm.app_meta WHERE id = 1");
      const env = rows[0]?.environment ?? null;
      if (env !== "local" && env !== "test") throw new Error(`Refusing --reset: app_meta.environment is ${env ?? "(empty)"}.`);
      await client.query(businessRestorePlan().truncate);
    }
    await assertSeedableDatabase(client);
    const dataset = generateDataset({ seed, today: day, timeZone: process.env.APP_TIMEZONE || undefined });
    await loadDataset(client, dataset);
    await client.query("UPDATE gtm.app_meta SET data_version = data_version + 1 WHERE id = 1");
    await client.query("COMMIT");
    console.log(`Seeded synthetic data (seed ${seed}, today ${day}):`);
    for (const [k, v] of Object.entries(datasetCounts(dataset))) console.log(`  ${k}: ${v}`);
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    client.release();
    await target.pool.end();
  }
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : "seed:synthetic failed.");
  process.exit(1);
});
