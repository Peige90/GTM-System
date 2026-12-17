// The synthetic dataset loads into a migrated database (all constraints hold)
// as the owner, inside a transaction that is rolled back.
import { Pool } from "pg";
import { afterAll, describe, expect, inject, it } from "vitest";
import { PLAN_COUNTS, generateDataset } from "../../scripts/lib/synthetic/dataset";
import { assertSeedableDatabase, loadDataset } from "../../scripts/lib/synthetic/load";

const owner = new Pool({ connectionString: inject("ownerUrl"), max: 1 });
afterAll(() => owner.end());

describe("seed:synthetic", () => {
  it("loads the real-size dataset and refuses a second load", async () => {
    const c = await owner.connect();
    try {
      await c.query("BEGIN");
      await c.query("DELETE FROM gtm.research_sources");
      await c.query("DELETE FROM gtm.timeline_events");
      await c.query("DELETE FROM gtm.merge_reviews");
      await c.query("DELETE FROM gtm.deals");
      await c.query("DELETE FROM gtm.account_tags");
      await c.query("DELETE FROM gtm.prospect_tags");
      await c.query("DELETE FROM gtm.prospects");
      await c.query("DELETE FROM gtm.accounts");
      await assertSeedableDatabase(c);
      const d = generateDataset({ today: "2027-03-15" });
      await loadDataset(c, d);
      const count = async (sql: string) => (await c.query<{ n: number }>(sql)).rows[0]!.n;
      expect(await count("SELECT count(*)::int n FROM gtm.accounts")).toBe(PLAN_COUNTS.accounts);
      expect(await count("SELECT count(*)::int n FROM gtm.prospects")).toBe(PLAN_COUNTS.prospects);
      expect(await count("SELECT count(*)::int n FROM gtm.deals")).toBe(PLAN_COUNTS.deals);
      expect(await count("SELECT count(*)::int n FROM gtm.deals WHERE deal_id IS NULL")).toBe(PLAN_COUNTS.dealsWithoutId);
      expect(await count("SELECT count(*)::int n FROM gtm.merge_reviews WHERE decision = 'pending'")).toBe(PLAN_COUNTS.pendingReviews);
      expect(await count("SELECT count(*)::int n FROM gtm.timeline_events WHERE type = 'field_conflict'")).toBe(PLAN_COUNTS.historyLines);
      // AC-6 shape: every event has a source label.
      expect(await count("SELECT count(*)::int n FROM gtm.timeline_events WHERE coalesce(source_label, '') = ''")).toBe(0);
      // Rollup invariant: status = max(own, prospects).
      expect(
        await count(`SELECT count(*)::int n FROM gtm.accounts a WHERE a.status <> (
          SELECT (ARRAY['Target','Outreach','Meeting','Qualified Lead'])[1 + max(r)] FROM (
            SELECT array_position(ARRAY['Target','Outreach','Meeting','Qualified Lead'], a.own_status) - 1 AS r
            UNION ALL SELECT array_position(ARRAY['Target','Outreach','Meeting','Qualified Lead'], p.status) - 1 FROM gtm.prospects p WHERE p.account_id = a.id) s)`),
      ).toBe(0);
      await expect(assertSeedableDatabase(c)).rejects.toThrow(/not empty/);
    } finally {
      await c.query("ROLLBACK");
      c.release();
    }
  });

  it("refuses a database labelled production", async () => {
    const c = await owner.connect();
    try {
      await c.query("BEGIN");
      await c.query("UPDATE gtm.app_meta SET environment = 'production' WHERE id = 1");
      await expect(assertSeedableDatabase(c)).rejects.toThrow(/production/);
    } finally {
      await c.query("ROLLBACK");
      c.release();
    }
  });
});
