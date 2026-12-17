// The synthetic dataset matches the PLAN §1 aggregates, is deterministic,
// stays within Unicode 13.0, and every timeline row passes the event registry.
import { describe, expect, it } from "vitest";
import { TIMELINE_PAYLOADS } from "@/domain/timeline";
import { PLAN_COUNTS, datasetCounts, generateDataset } from "../../scripts/lib/synthetic/dataset";

const d = generateDataset({ today: "2027-03-15" });

/** Code points assigned after Unicode 13.0 that a fixture could plausibly contain (14.0+: U+1FAE0.., U+1F6DD.., Arabic Ext-B, …). */
function maxUnicodeVersionOk(s: string): boolean {
  for (const ch of s) {
    const cp = ch.codePointAt(0)!;
    // Only BMP letters/marks/punctuation of long-standing blocks and no emoji or supplementary planes.
    if (cp > 0xffff) return false;
    if (cp >= 0x0870 && cp <= 0x089f) return false; // Arabic Extended-B (14.0)
  }
  return true;
}

describe("synthetic dataset", () => {
  it("matches the PLAN §1 sizes", () => {
    const c = datasetCounts(d);
    expect(c).toMatchObject({
      accounts: PLAN_COUNTS.accounts,
      prospects: PLAN_COUNTS.prospects,
      deals: PLAN_COUNTS.deals,
      dealsWithoutId: PLAN_COUNTS.dealsWithoutId,
      pendingReviews: PLAN_COUNTS.pendingReviews,
      tags: PLAN_COUNTS.tags,
      migrationTagCombos: PLAN_COUNTS.tagCombos,
      fieldConflicts: PLAN_COUNTS.historyLines,
      fieldConflictAccounts: PLAN_COUNTS.historyAccounts,
      fieldConflictProspects: PLAN_COUNTS.historyProspects,
    });
    expect(d.batches.filter((b) => b.note.includes("Lịch sử gộp"))).toHaveLength(PLAN_COUNTS.mergeLogRows);
  });

  it("is deterministic for a seed and a day", () => {
    const again = generateDataset({ today: "2027-03-15" });
    expect(again.accounts.slice(0, 50)).toEqual(d.accounts.slice(0, 50));
    expect(again.events.length).toBe(d.events.length);
    expect(generateDataset({ today: "2027-03-15", seed: 7 }).accounts[0]!.id).not.toBe(d.accounts[0]!.id);
  });

  it("every event validates against the registry; actors and sources are set", () => {
    for (const e of d.events) {
      expect(TIMELINE_PAYLOADS[e.type].safeParse(e.payload).success, e.type).toBe(true);
      expect(e.sourceLabel.trim()).not.toBe("");
      expect(e.createdAt).toBeInstanceOf(Date);
    }
    expect(d.events.filter((e) => e.type === "created")).toHaveLength(PLAN_COUNTS.accounts + PLAN_COUNTS.prospects);
    expect(new Set(d.events.map((e) => e.id)).size).toBe(d.events.length);
  });

  it("covers the read lane's cases: dated campaigns, research inside and outside 30 days, next actions, status history", () => {
    expect(d.tags.filter((t) => t.startDate).length).toBe(4);
    expect(d.events.filter((e) => e.type === "research").length).toBeGreaterThan(90);
    expect(d.researchSources.length).toBeGreaterThan(d.events.filter((e) => e.type === "research" && e.importBatchId).length);
    expect(d.accounts.filter((a) => a.nextActionDue === d.today).length).toBeGreaterThan(0);
    expect(d.events.filter((e) => e.type === "status_changed").length).toBeGreaterThan(200);
    expect(d.events.filter((e) => e.type === "tag_added").length).toBeGreaterThan(0);
  });

  it("keys are unique and names are obviously synthetic and within Unicode 13.0", () => {
    expect(new Set(d.accounts.map((a) => a.accountKey)).size).toBe(d.accounts.length);
    expect(new Set(d.prospects.map((p) => p.prospectKey)).size).toBe(d.prospects.length);
    for (const a of d.accounts) {
      expect(a.company).toMatch(/Testworks|Thử|Giả Lập|Mẫu|ทดสอบ|テスト|测试/);
      expect(maxUnicodeVersionOk(a.company)).toBe(true);
      if (a.website) expect(a.website).toContain("-synthetic-");
    }
    for (const p of d.prospects) expect(maxUnicodeVersionOk(p.fullName)).toBe(true);
    expect(d.accounts.some((a) => a.website?.endsWith(".com.au"))).toBe(true);
    expect(d.accounts.some((a) => a.website?.endsWith(".co.th"))).toBe(true);
    expect(d.prospects.some((p) => /@(gmail|outlook|yahoo)\.com$/.test(p.email ?? ""))).toBe(true);
  });
});

describe("recorded expectations (tests/oracle/synthetic/expected-counts.json)", () => {
  it("match the generator for the recorded seed and day", async () => {
    const { readFileSync } = await import("node:fs");
    const path = await import("node:path");
    const file = path.resolve(import.meta.dirname, "../oracle/synthetic/expected-counts.json");
    const recorded = JSON.parse(readFileSync(file, "utf8")) as { seed: number; today: string; counts: unknown };
    expect(datasetCounts(generateDataset({ seed: recorded.seed, today: recorded.today }))).toEqual(recorded.counts);
  });
});
