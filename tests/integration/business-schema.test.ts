// Business schema (PLAN §3.3) on a freshly migrated database: deferrable key
// constraints read from the catalog, the behaviours applyChangeSet relies on,
// and the constraints that protect invariants. Synthetic values only.
import { randomUUID } from "node:crypto";
import { Pool, type PoolClient } from "pg";
import { afterAll, describe, expect, inject, it } from "vitest";
import { EVENT_TYPES } from "@/domain/timeline";
import { emptyBusinessTables } from "../support/read-fixture";

const owner = new Pool({ connectionString: inject("ownerUrl"), max: 2 });
const app = new Pool({ connectionString: inject("appUrl"), max: 2 });
afterAll(async () => {
  // This file commits business rows; leave the shared test database empty for the next file.
  await emptyBusinessTables(owner);
  await owner.end();
  await app.end();
});

let seq = 1_000_000;
const tag = () => randomUUID().slice(0, 8);

async function account(c: Pool | PoolClient, key = `synthetic-${tag()}.example`) {
  const { rows } = await c.query<{ id: string }>(
    "INSERT INTO gtm.accounts (account_key, company, seq) VALUES ($1, 'Synthetic Co', $2) RETURNING id",
    [key, seq++],
  );
  return { id: rows[0]!.id, key };
}

async function prospect(c: Pool | PoolClient, accountId: string, key = `li:synthetic-${tag()}`) {
  const { rows } = await c.query<{ id: string }>(
    "INSERT INTO gtm.prospects (prospect_key, account_id, full_name, seq) VALUES ($1, $2, 'Test Person', $3) RETURNING id",
    [key, accountId, seq++],
  );
  return { id: rows[0]!.id, key };
}

/** Runs `fn` in a transaction as gtm_app and rolls back. */
async function inTx<T>(fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const c = await app.connect();
  try {
    await c.query("BEGIN");
    return await fn(c);
  } finally {
    await c.query("ROLLBACK").catch(() => {});
    c.release();
  }
}

describe("natural keys are UNIQUE DEFERRABLE INITIALLY DEFERRED", () => {
  it("catalog: condeferrable and condeferred on both keys", async () => {
    const { rows } = await owner.query<{ conname: string; contype: string; condeferrable: boolean; condeferred: boolean }>(
      `SELECT conname, contype, condeferrable, condeferred FROM pg_catalog.pg_constraint
        WHERE connamespace = 'gtm'::regnamespace AND conname IN ('accounts_account_key_key', 'prospects_prospect_key_key')
        ORDER BY conname`,
    );
    expect(rows).toEqual([
      { conname: "accounts_account_key_key", contype: "u", condeferrable: true, condeferred: true },
      { conname: "prospects_prospect_key_key", contype: "u", condeferrable: true, condeferred: true },
    ]);
  });

  it("two accounts can swap keys inside one transaction (checked at COMMIT)", async () => {
    const a = await account(app);
    const b = await account(app);
    const c = await app.connect();
    try {
      await c.query("BEGIN");
      await c.query("UPDATE gtm.accounts SET account_key = $2 WHERE id = $1", [a.id, b.key]);
      await c.query("UPDATE gtm.accounts SET account_key = $2 WHERE id = $1", [b.id, a.key]);
      await c.query("COMMIT");
    } finally {
      c.release();
    }
    const { rows } = await owner.query("SELECT id, account_key FROM gtm.accounts WHERE id = ANY($1) ORDER BY account_key", [[a.id, b.id]]);
    expect(Object.fromEntries(rows.map((r) => [r.id, r.account_key]))).toEqual({ [a.id]: b.key, [b.id]: a.key });
  });

  it("a duplicate key left at COMMIT fails with 23505", async () => {
    const a = await account(app);
    const c = await app.connect();
    try {
      await c.query("BEGIN");
      await c.query("INSERT INTO gtm.accounts (account_key, seq) VALUES ($1, 1)", [a.key]);
      await expect(c.query("COMMIT")).rejects.toMatchObject({ code: "23505", constraint: "accounts_account_key_key" });
    } finally {
      await c.query("ROLLBACK").catch(() => {});
      c.release();
    }
  });

  it("prospect keys behave the same", async () => {
    const acc = await account(app);
    const p = await prospect(app, acc.id);
    const c = await app.connect();
    try {
      await c.query("BEGIN");
      await c.query("INSERT INTO gtm.prospects (prospect_key, account_id, seq) VALUES ($1, $2, 1)", [p.key, acc.id]);
      await expect(c.query("COMMIT")).rejects.toMatchObject({ code: "23505", constraint: "prospects_prospect_key_key" });
    } finally {
      await c.query("ROLLBACK").catch(() => {});
      c.release();
    }
  });
});

describe("merge_reviews", () => {
  const review = (c: PoolClient, kind: string, cols: Record<string, string | null>, decision = "pending") =>
    c.query(
      `INSERT INTO gtm.merge_reviews (kind, decision, a_account_id, b_account_id, a_prospect_id, b_prospect_id, a_key, b_key, a_label, b_label)
       VALUES ($1, $2, $3, $4, $5, $6, 'ka', 'kb', 'A', 'B')`,
      [kind, decision, cols.aa ?? null, cols.ba ?? null, cols.ap ?? null, cols.bp ?? null],
    );

  it("an open pair is unique in either order; decided yes/superseded rows do not block it", async () => {
    await inTx(async (c) => {
      const a = await account(c);
      const b = await account(c);
      await review(c, "account", { aa: a.id, ba: b.id }, "yes");
      await review(c, "account", { aa: a.id, ba: b.id });
      await c.query("SAVEPOINT s");
      await expect(review(c, "account", { aa: b.id, ba: a.id }, "no")).rejects.toMatchObject({ code: "23505" });
      await c.query("ROLLBACK TO SAVEPOINT s");
    });
  });

  it("rows whose ids were nulled (B merged and deleted) never collide", async () => {
    await inTx(async (c) => {
      const a = await account(c);
      await review(c, "account", { aa: a.id, ba: null }, "no");
      await review(c, "account", { aa: a.id, ba: null }, "no");
      await review(c, "account", { aa: null, ba: null }, "no");
      await review(c, "account", { aa: null, ba: null }, "no");
    });
  });

  it("typed ids: an account review cannot carry prospect ids", async () => {
    await inTx(async (c) => {
      const a = await account(c);
      const p = await prospect(c, a.id);
      await expect(review(c, "account", { aa: a.id, bp: p.id })).rejects.toMatchObject({ code: "23514", constraint: "merge_reviews_typed_ids" });
    });
  });

  it("deleting B sets its id to null and keeps the key snapshot", async () => {
    const a = await account(owner);
    const b = await account(owner);
    const { rows } = await owner.query<{ id: string }>(
      `INSERT INTO gtm.merge_reviews (kind, a_account_id, b_account_id, a_key, b_key, a_label, b_label)
       VALUES ('account', $1, $2, $3, $4, 'A', 'B') RETURNING id`,
      [a.id, b.id, a.key, b.key],
    );
    await owner.query("DELETE FROM gtm.accounts WHERE id = $1", [b.id]);
    const r = (await owner.query("SELECT b_account_id, b_key FROM gtm.merge_reviews WHERE id = $1", [rows[0]!.id])).rows[0];
    expect(r).toEqual({ b_account_id: null, b_key: b.key });
  });
});

describe("timeline_events", () => {
  const insert = (c: PoolClient, v: { accountId: string; type: string; source?: string; actor?: string; hash?: string | null }) =>
    c.query(
      "INSERT INTO gtm.timeline_events (account_id, type, payload, source_label, actor, content_hash) VALUES ($1, $2, '{}'::jsonb, $3, $4, $5)",
      [v.accountId, v.type, v.source ?? "Manual", v.actor ?? "migration", v.hash ?? null],
    );

  it("accepts every registered type and rejects others, empty source labels, bad actors and misplaced hashes", async () => {
    await inTx(async (c) => {
      const a = await account(c);
      for (const t of EVENT_TYPES) await insert(c, { accountId: a.id, type: t, hash: t === "research" ? "h" : null });
      const bad: [Parameters<typeof insert>[1], string][] = [
        [{ accountId: a.id, type: "imported" }, "timeline_events_type"],
        [{ accountId: a.id, type: "note", source: "  " }, "timeline_events_source_label"],
        [{ accountId: a.id, type: "note", actor: "someone" }, "timeline_events_actor"],
        [{ accountId: a.id, type: "research", hash: null }, "timeline_events_content_hash"],
        [{ accountId: a.id, type: "note", hash: "h" }, "timeline_events_content_hash"],
      ];
      for (const [v, constraint] of bad) {
        await c.query("SAVEPOINT s");
        await expect(insert(c, v), constraint).rejects.toMatchObject({ code: "23514", constraint });
        await c.query("ROLLBACK TO SAVEPOINT s");
      }
      await insert(c, { accountId: a.id, type: "note", actor: `user:${randomUUID()}` });
      await insert(c, { accountId: a.id, type: "note", actor: "ai:claude" });
    });
  });
});

describe("other constraints", () => {
  it("deal_id is unique only when present", async () => {
    await inTx(async (c) => {
      const a = await account(c);
      const deal = (id: string | null) => c.query("INSERT INTO gtm.deals (deal_id, account_id, seq) VALUES ($1, $2, 1)", [id, a.id]);
      await deal(null);
      await deal(null);
      await deal("D-1");
      await expect(deal("D-1")).rejects.toMatchObject({ code: "23505" });
    });
  });

  it("goals: monthly metrics use YYYY-MM, pipeline uses YYYY", async () => {
    await inTx(async (c) => {
      const goal = (period: string, metric: string) => c.query("INSERT INTO gtm.goals (period, metric, target) VALUES ($1, $2, 1)", [period, metric]);
      await goal("2091-01", "calls");
      await goal("2091", "pipeline");
      for (const [p, m] of [["2091", "calls"], ["2091-01", "pipeline"], ["2091-13", "revenue"], ["2091-1", "revenue"]]) {
        await c.query("SAVEPOINT s");
        await expect(goal(p!, m!)).rejects.toMatchObject({ code: "23514" });
        await c.query("ROLLBACK TO SAVEPOINT s");
      }
    });
  });

  it("import batches cannot keep staged rows once committed or expired", async () => {
    await inTx(async (c) => {
      await expect(
        c.query("INSERT INTO gtm.import_batches (status, staged_rows) VALUES ('committed', '[]'::jsonb)"),
      ).rejects.toMatchObject({ code: "23514", constraint: "import_batches_no_rows_when_done" });
    });
  });

  it("campaign end date needs a start date on or before it", async () => {
    await inTx(async (c) => {
      const t = (s: string | null, e: string | null) =>
        c.query("INSERT INTO gtm.campaign_tags (name, start_date, end_date) VALUES ($1, $2, $3)", [`Synthetic ${tag()}`, s, e]);
      await t("2091-01-01", "2091-01-01");
      await t(null, null);
      for (const [s, e] of [[null, "2091-01-01"], ["2091-02-01", "2091-01-01"]]) {
        await c.query("SAVEPOINT s");
        await expect(t(s!, e!)).rejects.toMatchObject({ code: "23514", constraint: "campaign_tags_dates" });
        await c.query("ROLLBACK TO SAVEPOINT s");
      }
    });
  });

  it.each(["campaign_audit", "goal_audit", "user_audit"])("gtm_app cannot UPDATE or DELETE %s", async (table) => {
    await inTx(async (c) => {
      await c.query("SAVEPOINT s");
      await expect(c.query(`DELETE FROM gtm.${table}`)).rejects.toMatchObject({ code: "42501" });
      await c.query("ROLLBACK TO SAVEPOINT s");
      await expect(c.query(`UPDATE gtm.${table} SET created_at = created_at`)).rejects.toMatchObject({ code: "42501" });
    });
  });
});
