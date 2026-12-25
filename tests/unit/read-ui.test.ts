// Pure helpers behind the read pages (G-R): drill-down links parse back to the
// counted filter, URL edits, campaign state boundaries, research excerpts.
import { describe, expect, it } from "vitest";
import { accountsHref, prospectsHref, withParams } from "@/components/links";
import { formatDay, formatInstant, formatPercent, formatUsdShort } from "@/components/ui/format";
import { AccountFilter, ProspectFilter } from "@/domain/filters";
import { parseListState } from "@/domain/url";
import { campaignState } from "@/server/queries/campaigns";
import { excerpt } from "@/server/queries/dashboard";

const TAG = "3f0c1f9e-6a53-4a57-9f0c-0d4f6b1f2a11";
const parse = (href: string) => {
  const r = parseListState(new URL(href, "http://x").searchParams);
  if (!r.success) throw r.error;
  return r.data;
};

describe("drill-down links", () => {
  it("open the list with exactly the counted filter", () => {
    const a = { tags: [TAG, "none"], country: ["Viet Nam & co", "none"], dormant: true as const, lastTouchBucket: "180+" as const, campaignResult: { tagId: "running" as const, metric: "inCampaign" as const } };
    expect(parse(accountsHref(a))).toEqual({ mode: "accounts", filter: AccountFilter.parse(a) });
    const p = { followUp: true as const, businessLine: ["ESG" as const], campaignResult: { tagId: TAG, metric: "ql" as const } };
    expect(parse(prospectsHref(p))).toEqual({ mode: "prospects", filter: ProspectFilter.parse(p) });
    expect(accountsHref()).toBe("/accounts");
  });

  it("withParams replaces, repeats and removes keys", () => {
    expect(withParams("a=1&b=2&b=3", { b: ["4", "5"], a: undefined }, "/x")).toBe("/x?b=4&b=5");
    expect(withParams("page=2", { page: undefined }, "/x")).toBe("/x");
  });
});

describe("campaign state", () => {
  it("counts start and end days in full (AC-24)", () => {
    const today = "2027-03-15";
    expect(campaignState({ startDate: today, endDate: null }, today)).toBe("running");
    expect(campaignState({ startDate: "2027-03-01", endDate: today }, today)).toBe("running");
    expect(campaignState({ startDate: "2027-03-01", endDate: "2027-03-14" }, today)).toBe("done");
    expect(campaignState({ startDate: "2027-03-16", endDate: null }, today)).toBe("upcoming");
    expect(campaignState({ startDate: null, endDate: null }, today)).toBe("legacy");
  });
});

describe("display", () => {
  it("excerpt keeps the first sentence of the first paragraph without labels", () => {
    expect(excerpt("**Why now / Signal:** Raised a round. Hiring 12.\n\n**Outreach angle:** Data team")).toBe("Raised a round.");
    expect(excerpt("**Why now / Signal:** expansion\n\n**Outreach angle:** other")).toBe("expansion");
    expect(excerpt("x".repeat(500))).toHaveLength(160);
  });

  it("formats days, instants in the app time zone, rates and money", () => {
    expect(formatDay("2026-12-05")).toBe("5 Dec 2026");
    expect(formatDay(null)).toBe("—");
    expect(formatInstant(new Date("2026-12-31T18:30:00Z"), "Asia/Ho_Chi_Minh", { time: true })).toBe("1 Jan 2027 · 01:30");
    expect(formatPercent(null)).toBe("—");
    expect(formatPercent(0.156)).toBe("16%");
    expect(formatUsdShort(350_000)).toBe("$350k");
    expect(formatUsdShort(1_000_000)).toBe("$1.0M");
  });
});
