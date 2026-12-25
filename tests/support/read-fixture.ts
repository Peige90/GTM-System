// Shared setup for the read-lane integration tests (G-R): the synthetic
// real-size dataset committed into the shared test database as the owner,
// queries run as gtm_app (through PgBouncer in CI), cleanup empties every
// business table again so other test files see an empty database.
import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { businessRestorePlan } from "../../scripts/lib/restore-sql";
import { seedGoals } from "../../scripts/lib/seed-goals-core";
import { generateDataset, type SyntheticDataset } from "../../scripts/lib/synthetic/dataset";
import { assertSeedableDatabase, loadDataset } from "../../scripts/lib/synthetic/load";
import type { Actor } from "@/server/auth/guards";
import type { Db } from "@/server/db/client";
import { createDb } from "@/server/db/safe-db";
import type { ReadCtx } from "@/server/queries/context";
import { DEFAULT_TIMEZONE } from "@/domain/time";

export const FIXTURE_TODAY = "2027-03-15";
export const TZ = DEFAULT_TIMEZONE;

/** An Actor as the guards would build it (tests only: the brand cannot be forged in app code). */
export function fakeActor(role: "admin" | "viewer", userId: string = randomUUID()): Actor {
  return Object.freeze({ userId, sessionId: randomUUID(), role, name: `Test ${role}`, email: `${role}@example.test`, mustChangePassword: false }) as unknown as Actor;
}

export function ctxOf(db: Db, role: "admin" | "viewer" = "viewer", today = FIXTURE_TODAY): ReadCtx {
  return { actor: fakeActor(role), db, today, tz: TZ };
}

export function dbOf(pool: Pool | PoolClient): Db {
  return createDb(pool);
}

/** Loads the synthetic dataset (and the 2027 draft goals) and commits; returns it. `change` edits the dataset in memory first. */
export async function seedSynthetic(owner: Pool, change: (d: SyntheticDataset) => unknown = () => {}, today = FIXTURE_TODAY): Promise<SyntheticDataset> {
  const d = generateDataset({ today, timeZone: TZ });
  change(d);
  const c = await owner.connect();
  try {
    await c.query("BEGIN");
    // The test database is shared by every integration file and their order differs between
    // runs (it did in CI): start from empty business tables instead of assuming the previous
    // file cleaned up. Only ever on a database labelled `test`.
    const { rows } = await c.query<{ environment: string | null }>("SELECT environment FROM gtm.app_meta WHERE id = 1");
    if (rows[0]?.environment !== "test") throw new Error("seedSynthetic only runs on a database labelled test.");
    await c.query(businessRestorePlan().truncate);
    await assertSeedableDatabase(c);
    await loadDataset(c, d);
    await seedGoals(c, 2027);
    await c.query("COMMIT");
  } catch (e) {
    await c.query("ROLLBACK");
    throw e;
  } finally {
    c.release();
  }
  await owner.query("ANALYZE");
  return d;
}

/** Empties every business table of the shared test database (label `test` only). Files that commit business rows call it in afterAll; files that need an empty database call it first. */
export async function emptyBusinessTables(owner: Pool): Promise<void> {
  const { rows } = await owner.query<{ environment: string | null }>("SELECT environment FROM gtm.app_meta WHERE id = 1");
  if (rows[0]?.environment !== "test") throw new Error("emptyBusinessTables only runs on a database labelled test.");
  await owner.query(businessRestorePlan().truncate);
}
