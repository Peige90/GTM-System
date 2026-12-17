// Inserts a synthetic dataset (dataset.ts) into an empty local/test database,
// on one client inside the caller's transaction. Owner connection; never production.
import { drizzle } from "drizzle-orm/node-postgres";
import type { PoolClient } from "pg";
import * as schema from "../../../src/server/db/schema";
import type { SyntheticDataset } from "./dataset";

const CHUNK = 500;

async function chunks<T>(rows: readonly T[], insert: (part: T[]) => Promise<unknown>): Promise<void> {
  for (let i = 0; i < rows.length; i += CHUNK) await insert(rows.slice(i, i + CHUNK));
}

/** Refuses anything but an environment label of `local` or `test`, and a database that already has accounts. */
export async function assertSeedableDatabase(client: PoolClient): Promise<void> {
  const { rows } = await client.query<{ environment: string | null }>("SELECT environment FROM gtm.app_meta WHERE id = 1");
  const env = rows[0]?.environment ?? null;
  if (env !== "local" && env !== "test") {
    throw new Error(`Refusing to seed: app_meta.environment is ${env ?? "(empty)"}, not local or test.`);
  }
  const { rows: n } = await client.query<{ n: number }>("SELECT count(*)::int AS n FROM gtm.accounts");
  if (n[0]!.n > 0) throw new Error("Refusing to seed: gtm.accounts is not empty (use --reset on a local database).");
}

export async function loadDataset(client: PoolClient, d: SyntheticDataset): Promise<void> {
  const db = drizzle(client, { schema });
  await chunks(d.tags, (p) => db.insert(schema.campaignTags).values(p));
  await chunks(d.accounts, (p) => db.insert(schema.accounts).values(p));
  await chunks(d.prospects, (p) => db.insert(schema.prospects).values(p));
  await chunks(d.deals, (p) => db.insert(schema.deals).values(p));
  await chunks(d.accountTags, (p) => db.insert(schema.accountTags).values(p.map(({ accountId, tagId }) => ({ accountId, tagId }))));
  await chunks(d.prospectTags, (p) => db.insert(schema.prospectTags).values(p));
  await chunks(d.batches, (p) => db.insert(schema.importBatches).values(p));
  await chunks(d.sources, (p) => db.insert(schema.sources).values(p));
  await chunks(d.reviews, (p) => db.insert(schema.mergeReviews).values(p));
  await chunks(d.events, (p) =>
    db.insert(schema.timelineEvents).values(
      p.map((e) => ({
        id: e.id,
        accountId: e.accountId,
        prospectId: e.prospectId,
        type: e.type,
        payload: e.payload,
        sourceLabel: e.sourceLabel,
        importBatchId: e.importBatchId,
        actor: e.actor,
        createdAt: e.createdAt,
        contentHash: e.contentHash ?? null,
        supersededBy: e.supersededBy ?? null,
        deletedAt: e.deletedAt ?? null,
      })),
    ),
  );
  await chunks(d.researchSources, (p) => db.insert(schema.researchSources).values(p));
}
