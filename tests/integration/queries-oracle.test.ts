// Review G-R, M3: campaign results and goals against an oracle that is computed
// from the dataset in TypeScript and shares no code with src/server/queries
// (tests/support/read-oracle.ts), on the synthetic data plus the overlay cases
// (tests/support/read-overlay.ts).
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import type { SyntheticDataset } from "../../scripts/lib/synthetic/dataset";
import { ctxOf, dbOf, emptyBusinessTables, seedSynthetic } from "../support/read-fixture";
import { countryKey, oracle, vnMidnight, type Mode } from "../support/read-oracle";
import { applyOverlay } from "../support/read-overlay";
import { DashboardFilter, type AccountFilterInput, type ProspectFilterInput } from "@/domain/filters";
import { searchAccounts } from "@/server/queries/accounts";
import { campaignResults, type CampaignResultRow } from "@/server/queries/campaigns";
import type { ReadCtx } from "@/server/queries/context";
import { dashboardScope, dormant, researchSignals } from "@/server/queries/dashboard";
import { goalProgress, goalTable } from "@/server/queries/goals";
import { filterOptions } from "@/server/queries/meta";
import { searchProspects } from "@/server/queries/prospects";
import { accountsHref } from "@/components/links";

const owner = new Pool({ connectionString: inject("ownerUrl"), max: 2 });
const app = new Pool({ connectionString: inject("appUrl"), max: 3 });
let d: SyntheticDataset;
let o: ReturnType<typeof oracle>;
let cases: ReturnType<typeof applyOverlay>;
let ctx: ReadCtx;

beforeAll(async () => {
  d = await seedSynthetic(owner, (x) => (cases = applyOverlay(x)));
  o = oracle(d);
  ctx = ctxOf(dbOf(app));
}, 120_000);

afterAll(async () => {
  await emptyBusinessTables(owner);
  await app.end();
  await owner.end();
});

const pick = (r: CampaignResultRow) => ({ inCampaign: r.inCampaign, contacted: r.contacted, meetings: r.meetings, ql: r.ql });
const total = async (mode: Mode, f: AccountFilterInput | ProspectFilterInput) =>
  mode === "account" ? (await searchAccounts(ctx, { ...(f as AccountFilterInput), pageSize: 1 })).total : (await searchProspects(ctx, { ...(f as ProspectFilterInput), pageSize: 1 })).total;

describe.each(["account", "prospect"] as const)("campaign results, %s mode", (mode) => {
  it("every campaign row, dated and legacy, and the All row of each selection", async () => {
    const res = await campaignResults(ctx, { selection: "all", dim: "campaign", count: mode }, DashboardFilter.parse({}));
    expect(res.rows).toHaveLength(d.tags.length);
    for (const t of d.tags) {
      const row = res.rows.find((r) => r.key === t.id)!;
      expect(pick(row), t.name).toEqual(o.counts(mode, [t.id]).all);
      expect(row.legacy, t.name).toBe(!t.startDate);
    }
    expect(pick(res.all)).toEqual(o.counts(mode, d.tags.map((t) => t.id)).all);
    const running = await campaignResults(ctx, { selection: "running", count: mode }, DashboardFilter.parse({}));
    expect(pick(running.all)).toEqual(o.counts(mode, o.runningTags).all);
    expect(running.all.ql).toBeGreaterThan(0);
    for (const t of [d.tags[12]!, d.tags[1]!]) {
      const one = await campaignResults(ctx, { selection: t.id, count: mode }, DashboardFilter.parse({}));
      expect(pick(one.all), t.name).toEqual(o.counts(mode, [t.id]).all);
    }
  });

  it("the country view, including odd country values, and each cell opens its list", async () => {
    for (const [selection, tags] of [["running", o.runningTags], ["all", d.tags.map((t) => t.id)], [d.tags[12]!.id, [d.tags[12]!.id]]] as const) {
      const res = await campaignResults(ctx, { selection, dim: "country", count: mode }, DashboardFilter.parse({}));
      const want = o.counts(mode, [...tags]).byCountry;
      expect(Object.fromEntries(res.rows.map((r) => [r.key, pick(r)])), String(selection)).toEqual(want);
      if (selection !== "running") continue;
      for (const r of res.rows) for (const m of ["inCampaign", "contacted", "meetings", "ql"] as const) expect(await total(mode, r.drill[m]), `${r.key}/${m}`).toBe(r[m]);
    }
  });

  it("with the filter bar applied", async () => {
    const bar = DashboardFilter.parse({ country: ["Australia", "none"], businessLine: ["GEM"] });
    const res = await campaignResults(ctx, { selection: "running", count: mode }, bar);
    const keep = (a: SyntheticDataset["accounts"][number]) => ["Australia", "none"].includes(countryKey(a.country)) && a.businessLine === "GEM";
    expect(pick(res.all)).toEqual(o.counts(mode, o.runningTags, keep).all);
    for (const t of d.tags) expect(pick(res.rows.find((r) => r.key === t.id)!), t.name).toEqual(o.counts(mode, [t.id], keep).all);
  });
});

describe("goals", () => {
  it("calls, qualified leads and unlinked QL of the month, with events at 23:30 and 00:30 on its edge", async () => {
    const g = await goalProgress(ctx);
    expect(g.calls.actual).toBe(o.firstReachIn(2, "2027-03").length);
    expect(g.qualifiedLeads.pairs.map((x) => x.prospectId).sort()).toEqual(o.firstReachIn(3, "2027-03").map((p) => p.id).sort());
    expect(g.unlinkedQl.map((x) => x.accountId).sort()).toEqual(o.unlinkedIn("2027-03").map((a) => a.id).sort());
    expect(g.unlinkedQl.length).toBeGreaterThan(0);
    // The overlay is really in there: imports never count, the edge events do on their own side.
    const march = new Set(o.firstReachIn(3, "2027-03").map((p) => p.id));
    expect(cases.imported.filter((id) => march.has(id))).toHaveLength(1);
    expect(cases.edges.slice(0, 4).filter((id) => march.has(id))).toHaveLength(1);
    expect(g.calls).toMatchObject({ target: 5, isDraft: true });
    expect(g.revenue).toMatchObject({ target: 350_000, actual: null });
    expect(g.pipeline).toMatchObject({ target: 1_000_000, actual: null });
  });

  it("every month of both years in the Goals table", async () => {
    const admin = ctxOf(ctx.db, "admin");
    for (const year of ["2026", "2027"]) {
      const t = await goalTable(admin, year);
      for (const m of t.months) {
        const future = m.month > "2027-03";
        expect(m.calls.actual, m.month).toBe(future ? null : o.firstReachIn(2, m.month).length);
        expect(m.qualifiedLeads.actual, m.month).toBe(future ? null : o.firstReachIn(3, m.month).length);
      }
      const months = t.months.map((m) => m.month);
      expect(t.unlinkedQl.map((x) => x.accountId).sort()).toEqual(months.flatMap((m) => o.unlinkedIn(m)).map((a) => a.id).sort());
    }
  });
});

describe("other dashboard numbers", () => {
  const age = (iso: string) => (vnMidnight(d.today) - vnMidnight(iso)) / 86_400_000;
  const open = (x: string) => !["Won", "Lost", "Disqualified"].includes(x);

  it("dormant and its groups, follow-up, research in 30 days", async () => {
    const scope = await dashboardScope(ctx, DashboardFilter.parse({ campaign: "all" }));
    const asleep = d.accounts.filter((a) => a.status !== "Target" && open(a.outcome) && (a.lastTouch === null || age(a.lastTouch) > 90));
    const dm = await dormant(ctx, scope);
    expect(dm.total.count).toBe(asleep.length);
    expect(dm.buckets.map((b) => b.drill.count)).toEqual([
      asleep.filter((a) => a.lastTouch && age(a.lastTouch) <= 180).length,
      asleep.filter((a) => a.lastTouch && age(a.lastTouch) > 180).length,
      asleep.filter((a) => !a.lastTouch).length,
    ]);
    const follow = (x: { status: string; outcome: string; lastTouch: string | null }) => ["Meeting", "Qualified Lead"].includes(x.status) && x.outcome === "Open" && !!x.lastTouch && age(x.lastTouch) >= 31 && age(x.lastTouch) <= 90;
    expect(await total("account", { followUp: true })).toBe(d.accounts.filter(follow).length);
    expect(await total("prospect", { followUp: true })).toBe(d.prospects.filter(follow).length);
    const since = vnMidnight(d.today, -29);
    const recent = d.events.filter((e) => e.type === "research" && !e.deletedAt && !e.supersededBy && (e.createdAt.getTime() >= since || d.researchSources.some((s) => s.eventId === e.id && s.observedAt.getTime() >= since)));
    const r = await researchSignals(ctx, scope);
    expect(r.total.count).toBe(new Set(recent.map((e) => e.accountId)).size);
  });

  it("odd countries: options, links and lists agree and nothing throws (L4)", async () => {
    const options = await filterOptions(ctx);
    for (const c of options.country) {
      expect(await total("account", { country: [c.value] }), c.label.slice(0, 40)).toBe(c.count);
      expect(() => accountsHref({ country: [c.value] })).not.toThrow();
      expect(c.count).toBe(d.accounts.filter((a) => countryKey(a.country) === c.value).length);
    }
    expect(await total("account", { country: ["none"] })).toBe(d.accounts.filter((a) => countryKey(a.country) === "none").length);
  });
});
