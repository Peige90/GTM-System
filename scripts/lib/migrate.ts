// Apply the repo's migrations (drizzle/) and stamp app_meta.environment.
// The label is checked BEFORE any migration runs (setup plan §3.3): a database
// marked for another environment gets no migration at all.
import path from "node:path";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import type { Pool } from "pg";

export const MIGRATIONS_DIR = path.resolve(import.meta.dirname, "../../drizzle");

export type Environment = "local" | "test" | "production";

/** `undefined` when gtm.app_meta does not exist yet (before the first migration); `null` when not stamped. */
export async function readEnvironmentLabel(pool: Pool): Promise<string | null | undefined> {
  const exists = await pool.query<{ ok: boolean }>("SELECT to_regclass('gtm.app_meta') IS NOT NULL AS ok");
  if (!exists.rows[0]!.ok) return undefined;
  const { rows } = await pool.query<{ environment: string | null }>("SELECT environment FROM gtm.app_meta WHERE id = 1");
  return rows[0]?.environment ?? null;
}

function refuseOther(current: string | null | undefined, environment: Environment): void {
  if (typeof current === "string" && current !== environment) {
    throw new Error(`This database is marked "${current}", not "${environment}". Refusing to continue; no migration was applied.`);
  }
}

export async function runMigrations(pool: Pool, environment: Environment): Promise<void> {
  refuseOther(await readEnvironmentLabel(pool), environment);
  await migrate(drizzle(pool), { migrationsFolder: MIGRATIONS_DIR, migrationsSchema: "drizzle" });
  const current = await readEnvironmentLabel(pool);
  refuseOther(current, environment);
  if (current === null || current === undefined) {
    await pool.query("UPDATE gtm.app_meta SET environment = $1 WHERE id = 1", [environment]);
  }
}

export type BackupRunner = () => Promise<number>;

/**
 * db:migrate:prod core: run the backup first and stop on a non-zero exit
 * (a "skipped" backup before the first migration exits 0), then migrate.
 */
export async function migrateWithBackup(pool: Pool, environment: Environment, runBackup: BackupRunner): Promise<void> {
  const code = await runBackup();
  if (code !== 0) throw new Error(`Backup failed (exit ${code}). No migration was applied.`);
  await runMigrations(pool, environment);
}
