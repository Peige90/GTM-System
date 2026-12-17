import { describe, expect, it } from "vitest";
import {
  DEFAULT_TIMEZONE,
  addDays,
  dateInZone,
  dayBounds,
  daysBetween,
  fixedClock,
  isIsoDate,
  monthBounds,
  resolveTimezone,
  startOfDay,
  today,
  windowStart,
} from "@/domain/time";

describe("APP_TIMEZONE days", () => {
  it("defaults to Asia/Ho_Chi_Minh and rejects unknown zones", () => {
    expect(resolveTimezone(undefined)).toBe(DEFAULT_TIMEZONE);
    expect(resolveTimezone("")).toBe("Asia/Ho_Chi_Minh");
    expect(resolveTimezone("Australia/Sydney")).toBe("Australia/Sydney");
    expect(() => resolveTimezone("Mars/Base")).toThrow(/APP_TIMEZONE/);
  });

  it("today() follows the zone, not UTC (UTC+7: 17:00Z is already tomorrow)", () => {
    expect(today(fixedClock("2026-12-31T16:59:59Z"))).toBe("2026-12-31");
    expect(today(fixedClock("2026-12-31T17:00:00Z"))).toBe("2027-01-01");
    expect(today(fixedClock("2026-12-31T17:00:00Z"), "UTC")).toBe("2026-12-31");
  });

  it("day and month bounds are instants of local midnight", () => {
    expect(startOfDay("2027-01-01").toISOString()).toBe("2026-12-31T17:00:00.000Z");
    expect(dayBounds("2027-01-01")).toEqual({ start: new Date("2026-12-31T17:00:00Z"), end: new Date("2027-01-01T17:00:00Z") });
    expect(monthBounds("2027-02")).toEqual({ start: new Date("2027-01-31T17:00:00Z"), end: new Date("2027-02-28T17:00:00Z") });
    expect(monthBounds("2027-12").end).toEqual(new Date("2027-12-31T17:00:00Z"));
    expect(() => monthBounds("2027-13")).toThrow();
  });

  it("handles DST zones (Sydney: 2026-10-04 has 23 hours)", () => {
    const { start, end } = dayBounds("2026-10-04", "Australia/Sydney");
    expect((end.getTime() - start.getTime()) / 3_600_000).toBe(23);
    expect(dateInZone(start, "Australia/Sydney")).toBe("2026-10-04");
    expect(dateInZone(new Date(start.getTime() - 1), "Australia/Sydney")).toBe("2026-10-03");
  });

  it("30-day research window starts at the beginning of today − 29 (boundary 30/31)", () => {
    const t = "2027-03-31";
    const start = windowStart(t, 30);
    expect(start).toEqual(startOfDay("2027-03-02"));
    expect(daysBetween("2027-03-02", t)).toBe(29);
    expect(new Date(start.getTime() - 1) < start).toBe(true);
    expect(() => windowStart(t, 0)).toThrow();
  });

  it("calendar arithmetic", () => {
    expect(addDays("2027-02-28", 1)).toBe("2027-03-01");
    expect(addDays("2028-02-28", 1)).toBe("2028-02-29");
    expect(daysBetween("2027-01-01", "2026-10-03")).toBe(-90);
    expect(daysBetween("2026-10-02", "2027-01-01")).toBe(91);
    expect(isIsoDate("2027-02-30")).toBe(false);
    expect(isIsoDate("2027-2-3")).toBe(false);
    expect(() => addDays("bad", 1)).toThrow();
  });
});
