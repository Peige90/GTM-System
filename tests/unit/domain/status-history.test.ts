import { describe, expect, it } from "vitest";
import { firstReach, maxStatus, reachedBefore, reachedWithin, type StatusEvent } from "@/domain/status-history";

const d = (iso: string) => new Date(iso);
const user = "user:00000000-0000-4000-8000-000000000001";

describe("firstReach", () => {
  it("never / reached at the first event at or above the status", () => {
    const ev: StatusEvent[] = [
      { type: "created", at: d("2027-01-05T00:00:00Z"), actor: user, status: "Target" },
      { type: "status_changed", at: d("2027-02-10T00:00:00Z"), actor: user, to: "Outreach" },
      { type: "status_changed", at: d("2027-03-10T00:00:00Z"), actor: user, to: "Qualified Lead" },
    ];
    expect(firstReach(ev, "Meeting")).toEqual({ kind: "reached", at: d("2027-03-10T00:00:00Z") });
    expect(firstReach(ev, "Meeting", { exact: true })).toEqual({ kind: "never" });
    expect(firstReach(ev, "Outreach")).toEqual({ kind: "reached", at: d("2027-02-10T00:00:00Z") });
    expect(firstReach(ev.slice(0, 1), "Outreach")).toEqual({ kind: "never" });
  });

  it("a later drop and re-raise does not count again", () => {
    const ev: StatusEvent[] = [
      { type: "status_changed", at: d("2027-01-10T00:00:00Z"), actor: user, to: "Meeting" },
      { type: "status_changed", at: d("2027-02-10T00:00:00Z"), actor: user, to: "Outreach" },
      { type: "status_changed", at: d("2027-03-10T00:00:00Z"), actor: user, to: "Meeting" },
    ];
    expect(firstReach(ev, "Meeting")).toEqual({ kind: "reached", at: d("2027-01-10T00:00:00Z") });
  });

  it("migration baseline never counts", () => {
    const ev: StatusEvent[] = [
      { type: "created", at: d("2026-12-20T00:00:00Z"), actor: "migration", status: "Meeting" },
      { type: "status_changed", at: d("2027-01-10T00:00:00Z"), actor: user, to: "Qualified Lead" },
    ];
    expect(firstReach(ev, "Meeting")).toEqual({ kind: "baseline" });
    expect(firstReach(ev, "Qualified Lead")).toEqual({ kind: "reached", at: d("2027-01-10T00:00:00Z") });
    expect(firstReach(ev, "Meeting", { exact: true })).toEqual({ kind: "baseline" });
  });

  it("after a merge the earliest reach of either side wins (events are unioned on the kept record)", () => {
    const kept: StatusEvent[] = [{ type: "status_changed", at: d("2027-03-01T00:00:00Z"), actor: user, to: "Meeting" }];
    const dropped: StatusEvent[] = [{ type: "status_changed", at: d("2027-01-15T00:00:00Z"), actor: user, to: "Meeting" }];
    expect(firstReach([...kept, ...dropped], "Meeting")).toEqual({ kind: "reached", at: d("2027-01-15T00:00:00Z") });
    const droppedMigrated: StatusEvent[] = [{ type: "created", at: d("2026-12-20T00:00:00Z"), actor: "migration", status: "Meeting" }];
    expect(firstReach([...kept, ...droppedMigrated], "Meeting")).toEqual({ kind: "baseline" });
  });

  it("period helpers: [start, end) and baseline-before", () => {
    const r = { kind: "reached" as const, at: d("2027-02-01T00:00:00Z") };
    expect(reachedWithin(r, d("2027-02-01T00:00:00Z"), d("2027-03-01T00:00:00Z"))).toBe(true);
    expect(reachedWithin(r, d("2027-01-01T00:00:00Z"), d("2027-02-01T00:00:00Z"))).toBe(false);
    expect(reachedWithin({ kind: "baseline" }, d("2000-01-01"), d("2100-01-01"))).toBe(false);
    expect(reachedBefore({ kind: "baseline" }, d("2000-01-01"))).toBe(true);
    expect(reachedBefore(r, d("2027-02-01T00:00:00Z"))).toBe(false);
    expect(reachedBefore({ kind: "never" }, d("2100-01-01"))).toBe(false);
  });

  it("maxStatus", () => {
    expect(maxStatus("Outreach", "Meeting")).toBe("Meeting");
    expect(maxStatus(null, "Target")).toBe("Target");
    expect(maxStatus("Qualified Lead", null)).toBe("Qualified Lead");
  });
});
