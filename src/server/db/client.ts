import "server-only";
import { attachDatabasePool } from "@vercel/functions";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { buildPoolConfig } from "./pool-config";
import * as schema from "./schema";

export type Db = NodePgDatabase<typeof schema>;

let pool: Pool | undefined;
let db: Db | undefined;

/**
 * The app's only database handle. Reads only `APP_DATABASE_URL` (plan §3.2).
 * Created lazily so `next build` never needs the variable. The app talks to a
 * transaction-mode pooler: no named prepared statements, no session state.
 */
export function getDb(): Db {
  if (db) return db;
  const config = buildPoolConfig(process.env.APP_DATABASE_URL, { vercelEnv: process.env.VERCEL_ENV });
  pool = new Pool(config);
  // A connection dropped while the database sleeps must not crash the instance.
  pool.on("error", (err) => {
    console.error(JSON.stringify({ event: "db_pool_error", message: err.message }));
  });
  attachDatabasePool(pool);
  db = drizzle(pool, { schema });
  return db;
}
