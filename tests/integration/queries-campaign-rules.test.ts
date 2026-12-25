// AC-17 / AC-24 / AC-23 rules on small hand-built cases (SPEC §3.2f, §3.2-0,
// PLAN M4 campaignWindow). Everything is inserted inside one transaction on a
// gtm_app connection and rolled back. Each case also checks number == total.
import { randomUUID } from "node:crypto";
import { Pool, type PoolClient } from "pg";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { ctxOf, dbOf, emptyBusinessTables, TZ } from "../support/read-fixture";
import { DashboardFilter, type ProspectFilterInput, type AccountFilterInput } from "@/domain/filters";
import { addDays, startOfDay } from "@/domain/time";
import { actors, events, sourceLabels, type TimelineEventInput } from "@/domain/timeline";
import type { Status } from "@/domain/vocab";
import * as schema from "@/server/db/schema";
import { LIST_TEXT_MAX, searchAccounts } from "@/server/queries/accounts";
import { getAccount, timeline } from "@/server/queries/detail";
import { campaignResults, listCampaigns, runningCampaigns } from "@/server/queries/campaigns";
import type { ReadCtx } from "@/server/queries/context";
import { goalProgress } from "@/server/queries/goals";
import { searchProspects } from "@/server/queries/prospects";

const TODAY = "2027-03-15";
const app = new Pool({ connectionString: inject("appUrl"), max: 1 });
let client: PoolClient;
let ctx: ReadCtx;
let seq = 0;
const admin = actors.user(randomUUID());
const at = (date: string, hour = 10) => new Date(startOfDay(date, TZ).getTime() + hour * 3_600_000);
const day = (n: number) => addDays(TODAY, n);

beforeAll(async () => {
  // Hand-built cases need an empty business database; don't rely on the previous file (order varies).
  const owner = new Pool({ connectionString: inject("ownerUrl"), max: 1 });
  try {
    await emptyBusinessTables(owner);
  } finally {
    await owner.end();
  }
  client = await app.connect();
  await client.query("BEGIN");
  const { rows } = await client.query<{ n: number }>("SELECT count(*)::int AS n FROM gtm.accounts");
  if (rows[0]!.n !== 0) throw new Error("expected an empty business database");
  ctx = ctxOf(dbOf(client), "viewer", TODAY);
});

afterAll(async () => {
  await client.query("ROLLBACK");
  client.release();
  await app.end();
});

const db = () => dbOf(client);

async function tag(name: string, start: string | null, end: string | null) {
  const id = randomUUID();
  await db().insert(schema.campaignTags).values({ id, name, startDate: start, endDate: end });
  return id;
}

async function account(name: string, status: Status = "Target") {
  const id = randomUUID();
  await db().insert(schema.accounts).values({ id, accountKey: `rules-${name}`, company: name, ownStatus: status, status, outcome: status === "Target" ? "Not started" : "Open", seq: ++seq });
  await ev(events.created({ actor: actors.migration, sourceLabel: sourceLabels.migration, at: at(day(-200)) }, { accountId: id }, { status }));
  return id;
}

async function prospect(accountId: string, name: string, status: Status = "Target") {
  const id = randomUUID();
  await db().insert(schema.prospects).values({ id, prospectKey: `rules-${name}`, accountId, fullName: name, status, outcome: status === "Target" ? "Not started" : "Open", seq: ++seq });
  await ev(events.created({ actor: actors.migration, sourceLabel: sourceLabels.migration, at: at(day(-200)) }, { accountId, prospectId: id }, { status }));
  return id;
}

async function ev(e: TimelineEventInput) {
  await db().insert(schema.timelineEvents).values({ ...e, contentHash: e.contentHash ?? null });
}

const manual = (date: string, importBatchId: string | null = null) => ({
  actor: admin,
  sourceLabel: importBatchId ? "Import: rules.csv" : sourceLabels.manual,
  importBatchId,
  at: at(date),
});

async function tagAccount(accountId: string, tagId: string, date: string | null) {
  await db().insert(schema.accountTags).values({ accountId, tagId });
  if (date) await ev(events.tagAdded(manual(date), { accountId }, { tagId, tagName: "t" }));
}

async function tagProspect(accountId: string, prospectId: string, tagId: string, date: string | null) {
  await db().insert(schema.prospectTags).values({ prospectId, tagId });
  if (date) await ev(events.tagAdded(manual(date), { accountId, prospectId }, { tagId, tagName: "t" }));
}

async function setStatus(accountId: string, prospectId: string | null, from: Status, to: Status, date: string, importBatchId: string | null = null) {
  await ev(events.statusChanged(manual(date, importBatchId), { accountId, prospectId }, { from, to, locked: !importBatchId }));
  if (prospectId) await client.query("UPDATE gtm.prospects SET status = $2 WHERE id = $1", [prospectId, to]);
  else await client.query("UPDATE gtm.accounts SET own_status = $2 WHERE id = $1", [accountId, to]);
  await client.query(
    `UPDATE gtm.accounts a SET status = (SELECT (ARRAY['Target','Outreach','Meeting','Qualified Lead'])[1 + max(r)] FROM (
       SELECT array_position(ARRAY['Target','Outreach','Meeting','Qualified Lead'], a.own_status) - 1 AS r
       UNION ALL SELECT array_position(ARRAY['Target','Outreach','Meeting','Qualified Lead'], p.status) - 1 FROM gtm.prospects p WHERE p.account_id = a.id) s)
     WHERE a.id = $1`,
    [accountId],
  );
}

async function results(count: "account" | "prospect") {
  return campaignResults(ctx, { selection: "all", dim: "campaign", count }, DashboardFilter.parse({}));
}

async function rowOf(tagId: string, count: "account" | "prospect" = "account") {
  const res = await results(count);
  const row = res.rows.find((r) => r.key === tagId)!;
  for (const m of ["inCampaign", "contacted", "meetings", "ql"] as const) {
    const total =
      count === "account"
        ? (await searchAccounts(ctx, { ...(row.drill[m] as AccountFilterInput), pageSize: 1 })).total
        : (await searchProspects(ctx, { ...(row.drill[m] as ProspectFilterInput), pageSize: 1 })).total;
    expect(total, `${m} drill-down`).toBe(row[m]);
  }
  return row;
}

describe("campaign windows (AC-17)", () => {
  it("tagged before the start date: the window starts at start_date; a Meeting before it does not count", async () => {
    const t = await tag("Rules: early tag", day(-30), day(-1));
    const a1 = await account("Early A");
    const p1 = await prospect(a1, "Early P1");
    await tagAccount(a1, t, day(-40));
    await setStatus(a1, p1, "Target", "Outreach", day(-35));
    await setStatus(a1, p1, "Outreach", "Meeting", day(-33));
    const a2 = await account("Early B");
    const p2 = await prospect(a2, "Early P2");
    await tagAccount(a2, t, day(-40));
    await setStatus(a2, p2, "Target", "Meeting", day(-20));
    const row = await rowOf(t);
    expect(row).toMatchObject({ inCampaign: 2, contacted: 2, meetings: 1, ql: 0 });
  });

  it("a Meeting within 30 days after end_date counts, one day later does not", async () => {
    const t = await tag("Rules: grace", day(-80), day(-50));
    const inside = await account("Grace in");
    const pi = await prospect(inside, "Grace in P");
    await tagProspect(inside, pi, t, day(-80));
    await setStatus(inside, pi, "Target", "Meeting", day(-20)); // end + 30
    const outside = await account("Grace out");
    const po = await prospect(outside, "Grace out P");
    await tagProspect(outside, po, t, day(-80));
    await setStatus(outside, po, "Target", "Meeting", day(-19)); // end + 31
    const row = await rowOf(t);
    expect(row).toMatchObject({ inCampaign: 2, meetings: 1 });
    // The second one reached Outreach+ only after the window closed: not contacted either.
    expect(row.contacted).toBe(1);
    expect((await rowOf(t, "prospect")).meetings).toBe(1);
  });

  it("tag removed and added again: the window starts at the first tag_added", async () => {
    const t = await tag("Rules: re-tag", day(-60), null);
    const a = await account("Retag");
    await tagAccount(a, t, day(-50));
    await ev(events.tagRemoved(manual(day(-45)), { accountId: a }, { tagId: t, tagName: "t" }));
    await ev(events.tagAdded(manual(day(-10)), { accountId: a }, { tagId: t, tagName: "t" }));
    await setStatus(a, null, "Target", "Meeting", day(-30));
    expect(await rowOf(t)).toMatchObject({ inCampaign: 1, contacted: 1, meetings: 1 });
  });

  it("tagged in Excel (no event), untagged and tagged again: the campaign keeps its results (review M1)", async () => {
    const t = await tag("Rules: Excel re-tag", "2027-02-01", null);
    const a = await account("Excel retag");
    await tagAccount(a, t, null);
    await setStatus(a, null, "Target", "Qualified Lead", "2027-02-05");
    const cells = (r: { contacted: number; meetings: number; ql: number }) => [r.contacted, r.meetings, r.ql];
    expect(cells(await rowOf(t))).toEqual([1, 1, 1]);
    await ev(events.tagRemoved(manual("2027-02-10"), { accountId: a }, { tagId: t, tagName: "t" }));
    await ev(events.tagAdded(manual("2027-02-11"), { accountId: a }, { tagId: t, tagName: "t" }));
    expect(cells(await rowOf(t))).toEqual([1, 1, 1]);
    // The same through a prospect's own tag, in both modes.
    const t2 = await tag("Rules: Excel re-tag, prospect", "2027-02-01", null);
    const b = await account("Excel retag P");
    const p = await prospect(b, "Excel retag person");
    await tagProspect(b, p, t2, null);
    await setStatus(b, p, "Target", "Qualified Lead", "2027-02-05");
    await ev(events.tagRemoved(manual("2027-02-10"), { accountId: b, prospectId: p }, { tagId: t2, tagName: "t" }));
    await ev(events.tagAdded(manual("2027-02-11"), { accountId: b, prospectId: p }, { tagId: t2, tagName: "t" }));
    expect(cells(await rowOf(t2, "prospect"))).toEqual([1, 1, 1]);
    expect(cells(await rowOf(t2, "account"))).toEqual([1, 1, 1]);
  });

  it("two merged prospects are not counted twice", async () => {
    const t = await tag("Rules: merge", day(-60), null);
    const a = await account("Merge A");
    const kept = await prospect(a, "Merge kept");
    await tagProspect(a, kept, t, day(-60));
    // B's events were moved to the kept id by the merge: two Meetings, one person.
    await setStatus(a, kept, "Target", "Meeting", day(-40));
    await ev(events.statusChanged(manual(day(-30)), { accountId: a, prospectId: kept }, { from: "Target", to: "Meeting", locked: true }));
    expect(await rowOf(t, "prospect")).toMatchObject({ inCampaign: 1, meetings: 1 });
    expect(await rowOf(t, "account")).toMatchObject({ inCampaign: 1, meetings: 1 });
  });

  it("a record in two running campaigns counts for both; All counts it once", async () => {
    const t1 = await tag("Rules: both 1", day(-10), day(10));
    const t2 = await tag("Rules: both 2", day(-5), day(20));
    const a = await account("Both");
    const p = await prospect(a, "Both P");
    await tagAccount(a, t1, day(-10));
    await tagAccount(a, t2, day(-5));
    await setStatus(a, p, "Target", "Qualified Lead", day(-2));
    expect(await rowOf(t1)).toMatchObject({ inCampaign: 1, contacted: 1, meetings: 1, ql: 1 });
    expect(await rowOf(t2)).toMatchObject({ inCampaign: 1, contacted: 1, meetings: 1, ql: 1 });
    const running = await campaignResults(ctx, { selection: "running", dim: "campaign", count: "account" }, DashboardFilter.parse({}));
    const runningIds = (await runningCampaigns(ctx)).map((c) => c.id);
    expect(runningIds).toEqual(expect.arrayContaining([t1, t2]));
    const sumOfRows = running.rows.filter((r) => runningIds.includes(r.key)).reduce((s, r) => s + r.ql, 0);
    expect(running.all.ql).toBeLessThan(sumOfRows);
    expect((await searchAccounts(ctx, { ...(running.all.drill.ql as AccountFilterInput), pageSize: 1 })).total).toBe(running.all.ql);
  });

  it("legacy tags count by current status and are labelled legacy", async () => {
    const t = await tag("Rules: legacy", null, null);
    const a = await account("Legacy A", "Meeting");
    await tagAccount(a, t, null);
    const b = await account("Legacy B", "Target");
    await tagAccount(b, t, null);
    const row = await rowOf(t);
    expect(row.legacy).toBe(true);
    expect(row.campaign?.state).toBe("legacy");
    expect(row).toMatchObject({ inCampaign: 2, contacted: 1, meetings: 1, ql: 0 });
  });

  it("an upcoming campaign has nobody contacted yet; rates are null", async () => {
    const t = await tag("Rules: upcoming", day(5), day(40));
    const a = await account("Upcoming", "Outreach");
    await tagAccount(a, t, day(-1));
    const row = await rowOf(t);
    expect(row).toMatchObject({ inCampaign: 1, contacted: 0, meetings: 0, ql: 0, meetingRate: null, qlRate: null, smallSample: true });
  });
});

describe("list and timeline inputs (review L1, L6)", () => {
  it("a page past the end shows the last page; long text is cut for the list, whole in the detail", async () => {
    const a = await account("Long notes");
    await client.query("UPDATE gtm.accounts SET notes = $2, why_now_signal = $2 WHERE id = $1", [a, "n".repeat(5000)]);
    const p = await prospect(a, "Long notes person");
    await client.query("UPDATE gtm.prospects SET notes = $2 WHERE id = $1", [p, "m".repeat(5000)]);
    const last = await searchAccounts(ctx, { pageSize: 2 });
    const pages = Math.ceil(last.total / 2);
    const past = await searchAccounts(ctx, { pageSize: 2, page: pages + 50 });
    expect(past.page).toBe(pages);
    expect(past.rows.length).toBeGreaterThan(0);
    expect((await searchProspects(ctx, { pageSize: 1, page: 99_999 })).rows).toHaveLength(1);
    const row = (await searchAccounts(ctx, { q: "Long notes" })).rows[0]!;
    expect(row.notes!.length).toBeLessThanOrEqual(LIST_TEXT_MAX + 1);
    expect(row.whyNowSignal!.length).toBeLessThanOrEqual(LIST_TEXT_MAX + 1);
    expect((await searchProspects(ctx, { q: "Long notes person" })).rows[0]!.notes!.length).toBeLessThanOrEqual(LIST_TEXT_MAX + 1);
    expect((await getAccount(ctx, a))!.notes).toHaveLength(5000);
    const t = await timeline(ctx, { accountId: a }, { page: 500 });
    expect(t.page).toBe(1);
    expect(t.items.length).toBeGreaterThan(0);
  });
});

describe("running state follows APP_TIMEZONE days (AC-24)", () => {
  it("starting today is running; ending yesterday is done; ending today is running", async () => {
    const s = await tag("Rules: starts today", TODAY, day(30));
    const y = await tag("Rules: ended yesterday", day(-30), day(-1));
    const e = await tag("Rules: ends today", day(-30), TODAY);
    const byId = new Map((await listCampaigns(ctx)).map((c) => [c.id, c.state]));
    expect(byId.get(s)).toBe("running");
    expect(byId.get(y)).toBe("done");
    expect(byId.get(e)).toBe("running");
    const running = (await runningCampaigns(ctx)).map((c) => c.id);
    expect(running).toContain(s);
    expect(running).not.toContain(y);
  });
});

describe("goals of the month (AC-23 read part)", () => {
  it("counts first Meeting / first QL per prospect, ignores migration baselines, import-raised statuses and repeats", async () => {
    const before = await goalProgress(ctx);
    const a = await account("Goals A");
    const fresh = await prospect(a, "Goals fresh");
    await setStatus(a, fresh, "Target", "Qualified Lead", day(-3)); // jump: counts as Meeting and as QL
    const already = await prospect(a, "Goals baseline", "Meeting");
    await setStatus(a, already, "Meeting", "Qualified Lead", day(-2)); // first QL this month, Meeting is a baseline
    const earlier = await prospect(a, "Goals earlier");
    await setStatus(a, earlier, "Target", "Meeting", "2027-02-10");
    await setStatus(a, earlier, "Meeting", "Outreach", "2027-02-20");
    await setStatus(a, earlier, "Outreach", "Meeting", day(-1)); // second time: not a new call
    const imported = await prospect(a, "Goals imported");
    const batch = randomUUID();
    await db().insert(schema.importBatches).values({ id: batch, status: "committed", fileName: "rules.csv", sourceLabel: "Import: rules.csv" });
    await setStatus(a, imported, "Target", "Meeting", day(-4), batch); // raised by an import: not a call
    const g = await goalProgress(ctx);
    expect(g.calls.auto! - before.calls.auto!).toBe(1);
    expect(g.qualifiedLeads.auto! - before.qualifiedLeads.auto!).toBe(2);
    expect(g.qualifiedLeads.pairs.map((x) => x.person)).toEqual(expect.arrayContaining(["Goals fresh", "Goals baseline"]));
  });

  it("an account at QL with no prospect at QL is not counted and is listed as unlinked", async () => {
    const a = await account("Unlinked QL");
    await prospect(a, "Unlinked P", "Outreach");
    await setStatus(a, null, "Target", "Qualified Lead", day(-1));
    const g = await goalProgress(ctx);
    expect(g.unlinkedQl.map((x) => x.accountId)).toContain(a);
    expect(g.qualifiedLeads.pairs.map((x) => x.accountId)).not.toContain(a);
  });

  it("an account whose prospect reached QL is linked even after that prospect's status went down (review L5)", async () => {
    const a = await account("Linked then lowered");
    const p = await prospect(a, "Lowered P");
    await setStatus(a, p, "Target", "Qualified Lead", day(-5));
    await setStatus(a, p, "Qualified Lead", "Outreach", day(-3));
    await setStatus(a, null, "Target", "Qualified Lead", day(-1));
    expect((await goalProgress(ctx)).unlinkedQl.map((x) => x.accountId)).not.toContain(a);
  });

  it("pipeline at New Year: this year's target, the last value an admin entered (review M2)", async () => {
    await db().insert(schema.goals).values([
      { period: "2025", metric: "pipeline", target: "500000", actualOverride: "111000", isDraft: false },
      { period: "2026", metric: "pipeline", target: "900000", actualOverride: "294000", isDraft: false },
      { period: "2027", metric: "pipeline", target: "1000000", actualOverride: null, isDraft: true },
    ]);
    const at = (today: string) => goalProgress({ ...ctx, today });
    expect((await at("2026-12-31")).pipeline).toMatchObject({ target: 900_000, actual: 294_000, enteredFor: "2026", isDraft: false });
    expect((await at("2027-01-02")).pipeline).toMatchObject({ target: 1_000_000, actual: 294_000, enteredFor: "2026", isDraft: true });
    expect((await at("2028-01-02")).pipeline).toMatchObject({ target: null, actual: 294_000, enteredFor: "2026", isDraft: false });
  });

  it("no goal row: no target and no draft label", async () => {
    const g = await goalProgress({ ...ctx, today: "2029-05-05" });
    for (const c of [g.calls, g.qualifiedLeads, g.revenue]) expect(c).toMatchObject({ target: null, isDraft: false });
  });

  it("an admin's actual_override wins over the count", async () => {
    await db().insert(schema.goals).values({ period: "2027-03", metric: "calls", target: "5", actualOverride: "9", isDraft: false });
    const g = await goalProgress(ctx);
    expect(g.calls).toMatchObject({ actual: 9, overridden: true, isDraft: false, target: 5 });
  });
});
