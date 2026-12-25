// G-R gate (queries on the synthetic real-size dataset). Every dashboard / campaign number equals the `total` of the list
// its drill-down filter opens (AC-17, AC-22, AC-23 read part, AC-24 read part),
// on the synthetic real-size dataset, as gtm_app. Plus AC-5 on synthetic data.
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { datasetCounts, type SyntheticDataset } from "../../scripts/lib/synthetic/dataset";
import { ctxOf, dbOf, emptyBusinessTables, seedSynthetic } from "../support/read-fixture";
import { DashboardFilter, type AccountFilterInput, type ProspectFilterInput } from "@/domain/filters";
import { searchAccounts } from "@/server/queries/accounts";
import { campaignResults, listCampaigns } from "@/server/queries/campaigns";
import type { ReadCtx } from "@/server/queries/context";
import { actionQueue, dashboardScope, dataHealth, dormant, funnel, researchSignals, todo, type DashboardScope } from "@/server/queries/dashboard";
import { goalProgress } from "@/server/queries/goals";
import { searchProspects } from "@/server/queries/prospects";


const owner = new Pool({ connectionString: inject("ownerUrl"), max: 2 });
const app = new Pool({ connectionString: inject("appUrl"), max: 3 });
let d: SyntheticDataset;
let ctx: ReadCtx;

beforeAll(async () => {
  d = await seedSynthetic(owner);
  ctx = ctxOf(dbOf(app));
}, 120_000);

afterAll(async () => {
  await emptyBusinessTables(owner);
  await app.end();
  await owner.end();
});

async function accountTotal(filter: AccountFilterInput) {
  return (await searchAccounts(ctx, { ...filter, pageSize: 1 })).total;
}
async function prospectTotal(filter: ProspectFilterInput) {
  return (await searchProspects(ctx, { ...filter, pageSize: 1 })).total;
}

/** Every number of the dashboard under one scope, checked against its list. */
async function checkDashboard(df: DashboardFilter) {
  const scope: DashboardScope = await dashboardScope(ctx, df);
  const checked: number[] = [];
  const a = async (n: { count: number; filter: AccountFilterInput }) => {
    expect(await accountTotal(n.filter), JSON.stringify(n.filter)).toBe(n.count);
    checked.push(n.count);
  };
  const p = async (n: { count: number; filter: ProspectFilterInput }) => {
    expect(await prospectTotal(n.filter), JSON.stringify(n.filter)).toBe(n.count);
    checked.push(n.count);
  };
  const q = await actionQueue(ctx, scope);
  for (const cell of [q.overdue, q.dueToday, q.followUp]) {
    await a(cell.accounts);
    await p(cell.prospects);
  }
  await a(q.newResearch.accounts);
  const t = await todo(ctx, scope);
  await a(t.drill.accounts);
  await p(t.drill.prospects);
  const r = await researchSignals(ctx, scope);
  await a(r.total);
  await a(r.stillTarget);
  for (const t of r.byTag) await a(t.drill);
  for (const c of r.byCountry) await a(c.drill);
  expect(q.newResearch.accounts.count).toBe(r.stillTarget.count);
  const f = await funnel(ctx, scope);
  await a(f.total);
  for (const s of f.byStatus) await a(s.drill);
  for (const o of f.byOutcome) await a(o.drill);
  expect(f.byStatus.reduce((s, x) => s + x.drill.count, 0)).toBe(f.total.count);
  const dm = await dormant(ctx, scope);
  await a(dm.total);
  for (const b of dm.buckets) await a(b.drill);
  expect(dm.buckets.reduce((s, x) => s + x.drill.count, 0)).toBe(dm.total.count);
  for (const count of ["account", "prospect"] as const) {
    for (const dim of ["campaign", "country"] as const) {
      const res = await campaignResults(ctx, { selection: scope.selection, dim, count }, df);
      for (const row of [...res.rows, res.all]) {
        for (const metric of ["inCampaign", "contacted", "meetings", "ql"] as const) {
          const total = count === "account" ? await accountTotal(row.drill[metric] as AccountFilterInput) : await prospectTotal(row.drill[metric] as ProspectFilterInput);
          expect(total, `${count}/${dim}/${row.label}/${metric}`).toBe(row[metric]);
          checked.push(row[metric]);
        }
        // Meetings and QL are subsets of Contacted: rates never exceed 100%.
        expect(row.meetings).toBeLessThanOrEqual(row.contacted);
        expect(row.ql).toBeLessThanOrEqual(row.contacted);
        expect(row.smallSample).toBe(row.contacted < 20);
        if (row.contacted === 0) expect(row.meetingRate).toBeNull();
      }
    }
  }
  return checked;
}

describe("dashboard numbers equal the totals of their lists (AC-17, AC-22, AC-24)", () => {
  it("default selection: running campaigns", async () => {
    const scope = await dashboardScope(ctx, DashboardFilter.parse({}));
    expect(scope.selection).toBe("running");
    expect(scope.running.length).toBeGreaterThan(0);
    const checked = await checkDashboard(DashboardFilter.parse({}));
    expect(checked.some((n) => n > 0)).toBe(true);
  }, 120_000);

  it("all campaigns, and each dated campaign, with the filter bar applied", async () => {
    const campaigns = await listCampaigns(ctx);
    const dated = campaigns.filter((c) => c.state !== "legacy");
    expect(dated.map((c) => c.state).sort()).toEqual(["done", "done", "running", "upcoming"]);
    await checkDashboard(DashboardFilter.parse({ campaign: "all" }));
    for (const c of dated) await checkDashboard(DashboardFilter.parse({ campaign: c.id }));
    await checkDashboard(DashboardFilter.parse({ campaign: "all", country: ["Australia", "none"], industry: ["Fintech", "Insurance"], businessLine: ["GEM"] }));
    await checkDashboard(DashboardFilter.parse({ campaign: dated[0]!.id, tags: [campaigns[5]!.id, "none"] }));
  }, 300_000);

  it("the campaign table has a row per campaign and a distinct All row", async () => {
    const res = await campaignResults(ctx, { selection: "all", dim: "campaign", count: "account" }, DashboardFilter.parse({}));
    expect(res.rows).toHaveLength(d.tags.length);
    const sum = res.rows.reduce((s, r) => s + r.inCampaign, 0);
    // Records in several campaigns count once in All (SPEC §3.2f): All < sum of rows.
    expect(res.all.inCampaign).toBeLessThan(sum);
    expect(res.rows.filter((r) => r.legacy)).toHaveLength(12);
    // Legacy rows are grouped after the dated ones.
    expect(res.rows.slice(0, 4).every((r) => !r.legacy)).toBe(true);
  });

  it("Follow up now holds exactly the SPEC §3.2b records (AC-8)", async () => {
    const scope = await dashboardScope(ctx, DashboardFilter.parse({ campaign: "all" }));
    const t = await todo(ctx, scope, { kind: "all" });
    const day = (iso: string) => Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10));
    const age = (iso: string | null) => (iso ? (day(d.today) - day(iso)) / 86_400_000 : null);
    const open = (o: string) => !["Won", "Lost", "Disqualified"].includes(o);
    const expected = d.prospects.filter((p) => {
      if (!open(p.outcome)) return false;
      if (p.nextActionDue && p.nextActionDue <= d.today) return true;
      const a = age(p.lastTouch);
      return (p.status === "Meeting" || p.status === "Qualified Lead") && p.outcome === "Open" && a !== null && a >= 31 && a <= 90;
    });
    expect(t.counts.prospect).toBe(expected.length);
    expect(await prospectTotal({ todo: true })).toBe(expected.length);
    const expectedAccounts = d.accounts.filter((x) => {
      if (!open(x.outcome)) return false;
      if (x.nextActionDue && x.nextActionDue <= d.today) return true;
      const a = age(x.lastTouch);
      return (x.status === "Meeting" || x.status === "Qualified Lead") && x.outcome === "Open" && a !== null && a >= 31 && a <= 90;
    });
    expect(expectedAccounts.length).toBeGreaterThan(0);
    expect(t.counts.account).toBe(expectedAccounts.length);
    expect(await accountTotal({ todo: true })).toBe(expectedAccounts.length);
    // Outreach without a due next action is never listed.
    expect(t.rows.filter((r) => r.status === "Outreach" && r.priority === 2)).toHaveLength(0);
    // Priority order: overdue, due today, then the rest.
    const prios = t.rows.map((r) => r.priority);
    expect([...prios].sort()).toEqual(prios);
  });

  it("dataHealth numbers equal their lists, and only admins may read it (AC-9 read part)", async () => {
    const h = await dataHealth(ctxOf(ctx.db, "admin"));
    for (const n of [h.noProspects, h.missingSizeBand, h.missingIndustry, ...h.byDataFlag.map((x) => x.drill)]) {
      expect(await accountTotal(n.filter)).toBe(n.count);
    }
    const counts = datasetCounts(d);
    expect(h.noProspects.count).toBe(counts.accountsWithoutProspects);
    expect(h.missingIndustry.count).toBe(counts.accountsWithoutIndustry);
    expect(h.pendingReviews).toBe(32);
    await expect(dataHealth(ctxOf(ctx.db, "viewer"))).rejects.toThrow(/Forbidden/);
  });
});

describe("AC-5 on the synthetic dataset", () => {
  it('Size = "No data" returns every account without a size band', async () => {
    const expected = datasetCounts(d).accountsWithoutSizeBand;
    expect(await accountTotal({ sizeBand: ["none"] })).toBe(expected);
    expect(expected).toBe(2708);
  });
});

// ---- AC-4: every filter combination < 1 s at p95 on the real-size data (SPEC §3.3, AC-4) ----

const BUDGET_MS = 1000;

function p95(ms: number[]): number {
  const s = [...ms].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.ceil(s.length * 0.95) - 1)]!;
}

describe("AC-4 performance on the synthetic real-size dataset", () => {
  it(`list queries: p95 < ${BUDGET_MS} ms over filter combinations of both modes`, async () => {
    const campaigns = await listCampaigns(ctx);
    const running = campaigns.find((c) => c.state === "running")!;
    const tag = campaigns.find((c) => c.state === "legacy")!;
    const accountCombos: AccountFilterInput[] = [
      {},
      { q: "testworks" },
      { tags: [tag.id] },
      { tags: [tag.id, running.id], status: ["Meeting", "Qualified Lead"] },
      { tags: ["none"], country: ["Australia"] },
      { country: ["Vietnam", "none"], industry: ["Fintech"], sizeBand: ["none"] },
      { status: ["Outreach"], outcome: ["Open"], businessLine: ["GEM"], sort: "lastTouch", dir: "asc" },
      { sort: "prospectCount", dir: "desc", page: 3 },
      { sort: "dealValueUsd" },
      { dormant: true, lastTouchBucket: "180+" },
      { todo: true },
      { researchWithinDays: 30, status: ["Target"] },
      { campaignResult: { tagId: running.id, metric: "meetings" } },
      { campaignResult: { tagId: "all", metric: "contacted" }, country: ["Singapore"] },
      { noProspects: true, missingIndustry: true },
    ];
    const prospectCombos: ProspectFilterInput[] = [
      {},
      { q: "person" },
      { tags: [tag.id], status: ["Meeting"] },
      { seniority: ["C-level / Founder"], country: ["Australia"], sizeBand: ["none"] },
      { overdue: true },
      { followUp: true, sort: "company" },
      { campaignResult: { tagId: "running", metric: "ql" } },
      { contacted: true, outcome: ["Open"], sort: "lastTouch", dir: "asc" },
    ];
    const times: number[] = [];
    for (let round = 0; round < 3; round++) {
      for (const f of accountCombos) {
        const t0 = performance.now();
        await searchAccounts(ctx, f);
        times.push(performance.now() - t0);
      }
      for (const f of prospectCombos) {
        const t0 = performance.now();
        await searchProspects(ctx, f);
        times.push(performance.now() - t0);
      }
    }
    const v = p95(times);
    console.info(JSON.stringify({ event: "perf.list", samples: times.length, p95Ms: Math.round(v), maxMs: Math.round(Math.max(...times)) }));
    expect(v).toBeLessThan(BUDGET_MS);
  }, 300_000);

  it(`dashboard (every section of one page load): p95 < ${BUDGET_MS} ms`, async () => {
    const times: number[] = [];
    for (let i = 0; i < 8; i++) {
      const t0 = performance.now();
      const df = DashboardFilter.parse({});
      const scope = await dashboardScope(ctx, df);
      await Promise.all([
        goalProgress(ctx),
        actionQueue(ctx, scope),
        todo(ctx, scope),
        researchSignals(ctx, scope),
        funnel(ctx, scope),
        dormant(ctx, scope),
        campaignResults(ctx, { selection: scope.selection }, df),
      ]);
      times.push(performance.now() - t0);
    }
    const v = p95(times);
    console.info(JSON.stringify({ event: "perf.dashboard", samples: times.length, p95Ms: Math.round(v), maxMs: Math.round(Math.max(...times)) }));
    expect(v).toBeLessThan(BUDGET_MS);
  }, 300_000);
});
