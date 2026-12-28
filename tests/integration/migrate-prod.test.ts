// S-5: db:migrate:prod core. Runs on throwaway local databases with an
// injected backup runner; production is never touched.
import { randomBytes } from "node:crypto";
import { Pool } from "pg";
import { afterAll, describe, expect, inject, it } from "vitest";
import { migrateWithBackup, readEnvironmentLabel } from "../../scripts/lib/migrate";
import { dropDatabaseWhenIdle } from "../support/drop-db";

const admin = new Pool({ connectionString: inject("ownerUrl"), max: 1 });
const created: string[] = [];
afterAll(async () => {
  for (const db of created) await dropDatabaseWhenIdle(admin, db).catch(() => {});
  await admin.end();
});

async function freshDb(): Promise<Pool> {
  const name = `gtm_s5_${randomBytes(4).toString("hex")}`;
  await admin.query(`CREATE DATABASE ${name}`);
  created.push(name);
  const url = new URL(inject("ownerUrl"));
  url.pathname = `/${name}`;
  return new Pool({ connectionString: url.toString(), max: 1 });
}

async function migrationsApplied(pool: Pool): Promise<number> {
  const exists = (await pool.query<{ ok: boolean }>("SELECT to_regclass('drizzle.__drizzle_migrations') IS NOT NULL AS ok")).rows[0]!.ok;
  if (!exists) return 0;
  return (await pool.query<{ n: number }>("SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations")).rows[0]!.n;
}

describe("db:migrate:prod (S-5)", () => {
  it("stops when the backup exits non-zero: no migration applied", async () => {
    const pool = await freshDb();
    try {
      await expect(migrateWithBackup(pool, "production", async () => 1)).rejects.toThrow(/Backup failed \(exit 1\)/);
      expect(await migrationsApplied(pool)).toBe(0);
    } finally {
      await pool.end();
    }
  });

  it("runs after a skipped backup (exit 0 before the first migration) and labels the database production", async () => {
    const pool = await freshDb();
    try {
      let backupRan = false;
      await migrateWithBackup(pool, "production", async () => {
        backupRan = true;
        expect(await migrationsApplied(pool)).toBe(0);
        return 0;
      });
      expect(backupRan).toBe(true);
      expect(await migrationsApplied(pool)).toBeGreaterThan(0);
      expect(await readEnvironmentLabel(pool)).toBe("production");
      // Re-running on a production-labelled database is fine and applies nothing new.
      const before = await migrationsApplied(pool);
      await migrateWithBackup(pool, "production", async () => 0);
      expect(await migrationsApplied(pool)).toBe(before);
    } finally {
      await pool.end();
    }
  });

  it.each(["local", "test"])("refuses a database labelled %s before applying any migration", async (label) => {
    const pool = await freshDb();
    try {
      // An older database: app_meta exists and is labelled, but a migration is still pending.
      await pool.query("CREATE SCHEMA gtm");
      await pool.query("CREATE TABLE gtm.app_meta (id int PRIMARY KEY, data_version bigint NOT NULL DEFAULT 0, environment text)");
      await pool.query("INSERT INTO gtm.app_meta (id, environment) VALUES (1, $1)", [label]);
      const before = await migrationsApplied(pool);
      await expect(migrateWithBackup(pool, "production", async () => 0)).rejects.toThrow(
        new RegExp(`marked "${label}".*no migration was applied`),
      );
      expect(await migrationsApplied(pool)).toBe(before);
      expect(before).toBe(0);
      expect((await pool.query("SELECT to_regnamespace('drizzle') AS n")).rows[0].n).toBeNull();
    } finally {
      await pool.end();
    }
  });

  it("the shared test database (labelled test) is refused as production", async () => {
    const before = await migrationsApplied(admin);
    await expect(migrateWithBackup(admin, "production", async () => 0)).rejects.toThrow(/marked "test"/);
    expect(await migrationsApplied(admin)).toBe(before);
  });
});
