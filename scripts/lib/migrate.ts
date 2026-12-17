// Apply the repo's migrations (drizzle/) and stamp app_meta.environment.
import path from "node:path";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import type { Pool } from "pg";

export const MIGRATIONS_DIR = path.resolve(import.meta.dirname, "../../drizzle");

export type Environment = "local" | "test" | "production";

export async function runMigrations(pool: Pool, environment: Environment): Promise<void> {
  await migrate(drizzle(pool), { migrationsFolder: MIGRATIONS_DIR, migrationsSchema: "drizzle" });
  const { rows } = await pool.query<{ environment: string | null }>("SELECT environment FROM gtm.app_meta WHERE id = 1");
  const current = rows[0]?.environment ?? null;
  if (current !== null && current !== environment) {
    throw new Error(`This database is marked "${current}", not "${environment}". Refusing to continue.`);
  }
  if (current === null) {
    await pool.query("UPDATE gtm.app_meta SET environment = $1 WHERE id = 1", [environment]);
  }
}
