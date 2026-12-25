// G-R gate (queries on the synthetic real-size dataset). Every dashboard / campaign number equals the `total` of the list
// its drill-down filter opens (AC-17, AC-22, AC-23 read part, AC-24 read part),
// on the synthetic real-size dataset, as gtm_app. Plus AC-5 on synthetic data.
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { datasetCounts, type SyntheticDataset } from "../../scripts/lib/synthetic/dataset";
import { ctxOf, dbOf, emptyBusinessTables, seedSynthetic, TZ } from "../support/read-fixture";
import { DashboardFilter, type AccountFilterInput, type ProspectFilterInput } from "@/domain/filters";
import { searchAccounts } from "@/server/queries/accounts";
import { campaignResults, listCampaigns } from "@/server/queries/campaigns";
import type { ReadCtx } from "@/server/queries/context";
import { actionQueue, dashboardScope, dataHealth, dormant, funnel, researchSignals, todo, type DashboardScope } from "@/server/queries/dashboard";
import { goalProgress, goalTable } from "@/server/queries/goals";
import { searchProspects } from "@/server/queries/prospects";
import { firstReach, reachedBefore, reachedWithin, type StatusEvent } from "@/domain/status-history";
import { addDays, monthBounds, startOfDay, windowStart } from "@/domain/time";
import type { Status } from "@/domain/vocab";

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
    const accTodo = await accountTotal({ todo: true });
    expect(t.counts.account).toBe(accTodo);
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

// ---- independent oracle: the same rules computed in TypeScript from the dataset ----

type Ev = SyntheticDataset["events"][number];
const statusEvents = (evs: readonly Ev[]): StatusEvent[] =>
  evs.flatMap((e): StatusEvent[] => {
    if (e.type === "created") return [{ type: "created", at: e.createdAt, actor: e.actor, status: (e.payload as { status: Status }).status }];
    if (e.type === "status_changed") return [{ type: "status_changed", at: e.createdAt, actor: e.actor, to: (e.payload as { to: Status }).to }];
    return [];
  });

function byMember(ds: SyntheticDataset): Map<string, StatusEvent[]> {
  const m = new Map<string, Ev[]>();
  for (const e of ds.events) if (e.type === "created" || e.type === "status_changed") m.set(e.prospectId ?? e.accountId, [...(m.get(e.prospectId ?? e.accountId) ?? []), e]);
  return new Map([...m].map(([k, v]) => [k, statusEvents(v)]));
}

/** Campaign results of one dated campaign in account mode, straight from SPEC §3.2f with src/domain helpers. */
function oracleAccountResults(ds: SyntheticDataset, tagId: string) {
  const tag = ds.tags.find((t) => t.id === tagId)!;
  const start = startOfDay(tag.startDate!, TZ);
  const end = startOfDay([addDays(tag.endDate ?? ds.today, 31), addDays(ds.today, 1)].sort()[0]!, TZ);
  const members = byMember(ds);
  const tagEvents = ds.events.filter((e) => e.type === "tag_added" && (e.payload as { tagId: string }).tagId === tagId);
  const res = { inCampaign: 0, contacted: 0, meetings: 0, ql: 0 };
  for (const a of ds.accounts) {
    const people = ds.prospects.filter((p) => p.accountId === a.id);
    const links: (string | null)[] = [];
    if (ds.accountTags.some((x) => x.accountId === a.id && x.tagId === tagId)) links.push(null);
    for (const p of people) if (ds.prospectTags.some((x) => x.prospectId === p.id && x.tagId === tagId)) links.push(p.id);
    if (!links.length) continue;
    res.inCampaign++;
    const first = Math.min(
      ...links.map((via) => {
        const ts = tagEvents.filter((e) => e.accountId === a.id && e.prospectId === via).map((e) => e.createdAt.getTime());
        return ts.length ? Math.min(...ts) : start.getTime();
      }),
    );
    const wStart = new Date(Math.max(start.getTime(), first));
    if (wStart >= end) continue;
    const ids = [a.id, ...people.map((p) => p.id)];
    const reach = (s: Status) => ids.map((id) => firstReach(members.get(id) ?? [], s));
    if (reach("Outreach").some((r) => reachedBefore(r, end))) res.contacted++;
    if (reach("Meeting").some((r) => reachedWithin(r, wStart, end))) res.meetings++;
    if (reach("Qualified Lead").some((r) => reachedWithin(r, wStart, end))) res.ql++;
  }
  return res;
}

describe("oracle: SQL numbers match the domain rules computed in TypeScript", () => {
  it("campaign results of every dated campaign (account mode)", async () => {
    const res = await campaignResults(ctx, { selection: "all", dim: "campaign", count: "account" }, DashboardFilter.parse({}));
    let nonZero = 0;
    for (const t of d.tags.filter((x) => x.startDate)) {
      const row = res.rows.find((r) => r.key === t.id)!;
      const want = oracleAccountResults(d, t.id);
      expect({ inCampaign: row.inCampaign, contacted: row.contacted, meetings: row.meetings, ql: row.ql }, t.name).toEqual(want);
      if (want.meetings > 0) nonZero++;
    }
    expect(nonZero).toBeGreaterThan(0);
  });

  it("calls and qualified leads of the month (AC-23 read part)", async () => {
    const g = await goalProgress(ctx);
    expect(g.month).toBe("2027-03");
    const { start, end } = monthBounds("2027-03", TZ);
    const members = byMember(d);
    const calls = d.prospects.filter((p) => reachedWithin(firstReach(members.get(p.id) ?? [], "Meeting"), start, end));
    const ql = d.prospects.filter((p) => reachedWithin(firstReach(members.get(p.id) ?? [], "Qualified Lead"), start, end));
    expect(g.calls.actual).toBe(calls.length);
    expect(g.calls.target).toBe(5);
    expect(g.calls.isDraft).toBe(true);
    expect(g.qualifiedLeads.actual).toBe(ql.length);
    expect(g.qualifiedLeads.pairs.map((x) => x.prospectId).sort()).toEqual(ql.map((p) => p.id).sort());
    expect(calls.length + ql.length).toBeGreaterThan(0);
    expect(g.revenue.target).toBe(350_000);
    expect(g.pipeline.target).toBe(1_000_000);
    const table = await goalTable(ctx, "2027");
    expect(table.months).toHaveLength(12);
    expect(table.months[2]!.calls.actual).toBe(g.calls.actual);
    expect(table.months[11]!.calls.actual).toBeNull();
    expect(table.totals.revenue.target).toBe(350_000);
  });

  it("dormant, follow-up and research-30-days counts", async () => {
    const day = (iso: string) => Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10));
    const age = (iso: string | null) => (iso ? (day(d.today) - day(iso)) / 86_400_000 : null);
    const open = (o: string) => !["Won", "Lost", "Disqualified"].includes(o);
    const dormantWant = d.accounts.filter((a) => a.status !== "Target" && open(a.outcome) && (a.lastTouch === null || age(a.lastTouch)! > 90)).length;
    expect(await accountTotal({ dormant: true })).toBe(dormantWant);
    const followWant = d.accounts.filter((a) => ["Meeting", "Qualified Lead"].includes(a.status) && a.outcome === "Open" && a.lastTouch && age(a.lastTouch)! >= 31 && age(a.lastTouch)! <= 90).length;
    expect(await accountTotal({ followUp: true })).toBe(followWant);
    const since = windowStart(d.today, 30, TZ).getTime();
    const live = d.events.filter((e) => e.type === "research" && !e.deletedAt && !e.supersededBy);
    const recent = new Set(
      live.filter((e) => e.createdAt.getTime() >= since || d.researchSources.some((s) => s.eventId === e.id && s.observedAt.getTime() >= since)).map((e) => e.accountId),
    );
    expect(await accountTotal({ researchWithinDays: 30 })).toBe(recent.size);
    // The manual entries 29 and 30 days ago are inside, 31 is outside, the deleted one never counts.
    expect(recent.size).toBeGreaterThan(0);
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
