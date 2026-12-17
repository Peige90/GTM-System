import { describe, expect, it } from "vitest";
import { rollup } from "@/domain/rollup";

describe("rollup()", () => {
  it("account status = max(own, prospects); last touch = max; ties keep the account as source", () => {
    expect(rollup({ ownStatus: "Outreach", ownLastTouch: "2026-10-01", prospects: [] })).toEqual({
      status: "Outreach",
      lastTouch: "2026-10-01",
      statusSource: { kind: "own" },
    });
    expect(
      rollup({
        ownStatus: "Outreach",
        ownLastTouch: "2026-10-01",
        prospects: [
          { id: "p1", status: "Outreach", lastTouch: "2026-11-05" },
          { id: "p2", status: "Meeting", lastTouch: null },
          { id: "p3", status: "Meeting", lastTouch: "2026-09-01" },
        ],
      }),
    ).toEqual({ status: "Meeting", lastTouch: "2026-11-05", statusSource: { kind: "prospect", prospectId: "p2" } });
    expect(rollup({ ownStatus: "Qualified Lead", ownLastTouch: null, prospects: [{ id: "p", status: "Qualified Lead", lastTouch: null }] })).toEqual({
      status: "Qualified Lead",
      lastTouch: null,
      statusSource: { kind: "own" },
    });
  });

  it("lowering the own status below a prospect keeps the rolled-up status from that prospect", () => {
    const r = rollup({ ownStatus: "Target", ownLastTouch: "2026-12-01", prospects: [{ id: "p", status: "Meeting", lastTouch: "2026-11-01" }] });
    expect(r.status).toBe("Meeting");
    expect(r.statusSource).toEqual({ kind: "prospect", prospectId: "p" });
    expect(r.lastTouch).toBe("2026-12-01");
  });
});
