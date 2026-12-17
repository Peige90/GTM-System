// pnpm seed-goals: SPEC §3.8 drafts, idempotent, never overwrites an edit.
import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";
import { Pool } from "pg";
import { afterAll, describe, expect, inject, it } from "vitest";
import { DRAFT_REVENUE, draftGoals, seedGoals } from "../../scripts/lib/seed-goals-core";

const owner = new Pool({ connectionString: inject("ownerUrl"), max: 1 });
afterAll(() => owner.end());
const root = path.resolve(import.meta.dirname, "../..");

describe("seed-goals", () => {
  it("drafts: 12 months of calls 5 / QL 3 / revenue (sum 350K, Jan 0, Dec 50K) and pipeline 1,000,000", () => {
    const rows = draftGoals(2027);
    expect(rows).toHaveLength(37);
    expect(DRAFT_REVENUE.reduce((s, x) => s + x, 0)).toBe(350_000);
    expect(rows.find((r) => r.period === "2027-01" && r.metric === "revenue")!.target).toBe(0);
    expect(rows.find((r) => r.period === "2027-02" && r.metric === "revenue")!.target).toBe(10_000);
    expect(rows.find((r) => r.period === "2027-12" && r.metric === "revenue")!.target).toBe(50_000);
    expect(rows.filter((r) => r.metric === "calls").every((r) => r.target === 5)).toBe(true);
    expect(rows.filter((r) => r.metric === "qualified_leads").every((r) => r.target === 3)).toBe(true);
    expect(rows.find((r) => r.metric === "pipeline")).toEqual({ period: "2027", metric: "pipeline", target: 1_000_000 });
  });

  it("inserts once, keeps admin edits on re-run", async () => {
    const c = await owner.connect();
    try {
      await c.query("BEGIN");
      await c.query("DELETE FROM gtm.goals WHERE period LIKE '2091%'");
      expect(await seedGoals(c, 2091)).toEqual({ inserted: 37, total: 37 });
      await c.query("UPDATE gtm.goals SET target = 7, is_draft = false WHERE period = '2091-03' AND metric = 'calls'");
      expect(await seedGoals(c, 2091)).toEqual({ inserted: 0, total: 37 });
      const { rows } = await c.query("SELECT target::int AS target, is_draft FROM gtm.goals WHERE period = '2091-03' AND metric = 'calls'");
      expect(rows[0]).toEqual({ target: 7, is_draft: false });
      const sum = await c.query("SELECT sum(target)::int AS s, bool_and(is_draft) AS d FROM gtm.goals WHERE metric = 'revenue' AND period LIKE '2091-%'");
      expect(sum.rows[0]).toEqual({ s: 350_000, d: true });
    } finally {
      await c.query("ROLLBACK");
      c.release();
    }
  });

  it("CLI: --target local seeds the local database; no --target is refused", async () => {
    const run = (args: string[]) =>
      promisify(execFile)(path.join(root, "node_modules/.bin/tsx"), ["scripts/seed-goals.ts", ...args], {
        cwd: root,
        env: { ...process.env, GTM_LOCAL_DATABASE_URL: inject("ownerUrl") },
      });
    await expect(run([])).rejects.toMatchObject({ stderr: expect.stringMatching(/--target/) });
    try {
      const out = await run(["--target", "local", "--year", "2092"]);
      expect(out.stdout).toMatch(/inserted 37 of 37/);
      const again = await run(["--target", "local", "--year", "2092"]);
      expect(again.stdout).toMatch(/inserted 0 of 37/);
    } finally {
      await owner.query("DELETE FROM gtm.goals WHERE period LIKE '2092%'");
    }
  });
});
