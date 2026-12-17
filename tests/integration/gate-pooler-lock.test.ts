import { describe, expect, inject, it } from "vitest";
import { judgeGate, runGate } from "../../scripts/lib/gate-core";

// Locally this runs against embedded Postgres directly; in CI the app URL goes
// through PgBouncer in transaction mode, which is the case the gate exists for.
describe("gate M0.11: advisory xact lock serialises writers (P-7)", () => {
  it("passes with the lock and loses updates without it", async () => {
    const base = { ownerUrl: inject("ownerUrl"), appUrl: inject("appUrl"), clients: 6, sleepSeconds: 0.2 };
    const locked = await runGate({ ...base, useLock: true, schema: "gtm_gate_t1" });
    const control = await runGate({ ...base, useLock: false, schema: "gtm_gate_t2" });
    expect(locked.finalCounter).toBe(6);
    expect(locked.overlaps).toBe(0);
    expect(control.finalCounter).toBeLessThan(6);
    expect(judgeGate(locked, control)).toEqual({ pass: true, reasons: [] });
  });

  it("reports a control run that lost nothing as not conclusive", () => {
    const ok = { clients: 5, finalCounter: 5, distinctBackends: 5, overlaps: 0, intervalsMs: [] };
    expect(judgeGate(ok, ok).pass).toBe(false);
  });
});
