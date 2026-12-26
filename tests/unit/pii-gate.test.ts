// G-PII in code (build plan §3.4): production writes need the recorded choice and a fresh pre-pii PASS for the same database.
import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { assertPiiGate } from "../../scripts/lib/pii-gate";

const dir = mkdtempSync(path.join(tmpdir(), "gtm-pii-gate-"));
const pass = (v: object, mode = 0o600) => {
  const f = path.join(dir, `p-${Math.random().toString(36).slice(2)}.json`);
  writeFileSync(f, JSON.stringify(v), { mode });
  chmodSync(f, mode);
  return f;
};
const now = new Date("2027-05-01T10:00:00Z");
const target = { host: "ep-x.us-east-2.aws.neon.tech", database: "neondb" };
const decided = { gPii: { value: "ACCEPT-RISK" as const, decidedAt: "2027-05-01T09:00:00Z" } };
const ok = { result: "PASS", at: "2027-05-01T09:30:00Z", ...target };

describe("assertPiiGate", () => {
  it("passes only with the decision and a PASS younger than 60 minutes for this database", () => {
    expect(() => assertPiiGate(target, { decisions: decided, passFile: pass(ok), now })).not.toThrow();
    expect(() => assertPiiGate(target, { decisions: {}, passFile: pass(ok), now })).toThrow(/G-PII/);
    expect(() => assertPiiGate(target, { decisions: decided, passFile: path.join(dir, "missing.json"), now })).toThrow(/pre-pii/);
    expect(() => assertPiiGate(target, { decisions: decided, passFile: pass({ ...ok, at: "2027-05-01T08:00:00Z" }), now })).toThrow(/older/);
    expect(() => assertPiiGate(target, { decisions: decided, passFile: pass({ ...ok, database: "other" }), now })).toThrow(/another database/);
    expect(() => assertPiiGate(target, { decisions: decided, passFile: pass({ ...ok, result: "FAIL" }), now })).toThrow(/pre-pii/);
    expect(() => assertPiiGate(target, { decisions: decided, passFile: pass(ok, 0o644), now })).toThrow(/pre-pii/);
  });
});
