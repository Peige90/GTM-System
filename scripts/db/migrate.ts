// pnpm db:migrate: apply migrations to the LOCAL database (GTM_LOCAL_DATABASE_URL)
// and mark it environment = 'local'. Production migration is a later step (M0.12).
import { runMigrations } from "../lib/migrate";
import { openTarget } from "../lib/target-db";

async function main() {
  const { pool } = openTarget();
  try {
    await runMigrations(pool, "local");
    console.log("Migrations applied; app_meta.environment = local.");
  } finally {
    await pool.end();
  }
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
