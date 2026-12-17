// pnpm db:migrate        apply migrations to the LOCAL database (GTM_LOCAL_DATABASE_URL), mark it 'local'.
// pnpm db:migrate:prod   = --target production: retype the database name, run the
//                        production backup first (stop if it fails), check the
//                        environment label, then migrate and mark it 'production'.
import { spawn } from "node:child_process";
import path from "node:path";
import { migrateWithBackup, runMigrations } from "../lib/migrate";
import { childEnvFor, type ProdEnv } from "../lib/prod-env";
import { confirmDatabase } from "../lib/prompt";
import { openTarget } from "../lib/target-db";

const REPO = path.resolve(import.meta.dirname, "../..");

/** tools/backup/backup.ts --target production as a child, with prod.env handed over explicitly. */
function productionBackup(env: ProdEnv): Promise<number> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--import", "tsx", path.join(REPO, "tools/backup/backup.ts"), "--target", "production"], {
      cwd: REPO,
      env: childEnvFor(env),
      stdio: ["ignore", "inherit", "inherit"],
    });
    child.on("error", reject);
    child.on("close", (code) => resolve(code ?? 1));
  });
}

async function main() {
  const target = openTarget();
  try {
    if (target.kind === "production") {
      await confirmDatabase(target.database);
      await migrateWithBackup(target.pool, "production", () => productionBackup(target.env));
      console.log("Migrations applied; app_meta.environment = production. Next: pnpm check:db --target production");
    } else {
      await runMigrations(target.pool, "local");
      console.log("Migrations applied; app_meta.environment = local.");
    }
  } finally {
    await target.pool.end();
  }
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : "Migration failed.");
  process.exit(1);
});
