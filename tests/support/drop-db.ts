// Dropping a throwaway test database safely.
//
// DROP ... WITH (FORCE) terminates any backend still connected. A pg Pool's
// end() can resolve while a client's own disconnect is still in flight; the
// server-side termination (57P01) then reaches that client with no error
// listener and Vitest reports it as an unhandled error, failing the run even
// though every test passed (seen in CI in backup-drill and post-rebuild).
// Wait until the database has no backends left, then drop it.
import type { Pool } from "pg";

export async function dropDatabaseWhenIdle(admin: Pool, db: string): Promise<void> {
  if (!/^[a-z_][a-z0-9_]*$/.test(db)) throw new Error("unexpected test database name");
  for (let i = 0; i < 100; i++) {
    const { rows } = await admin.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()",
      [db],
    );
    if (rows[0]!.n === 0) break;
    await new Promise((r) => setTimeout(r, 50));
  }
  await admin.query(`DROP DATABASE IF EXISTS ${db} WITH (FORCE)`);
}
