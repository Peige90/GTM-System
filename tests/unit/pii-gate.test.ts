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
const decided = { gPii: { value: "ACCEPT-RISK" as const, decidedAt: "2027-05-01T09:00:00Z", ...target } };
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
    expect(() => assertPiiGate(target, { decisions: { gPii: { ...decided.gPii, database: "other" } }, passFile: pass(ok), now })).toThrow(/decision was recorded for another database/);
  });
  it("ignores GTM_DECISIONS_FILE / GTM_PRE_PII_FILE: only the fixed paths count", () => {
    const f = path.join(dir, "decisions.json");
    writeFileSync(f, JSON.stringify({ "g-pii": decided.gPii }), { mode: 0o600 });
    const before = { d: process.env.GTM_DECISIONS_FILE, p: process.env.GTM_PRE_PII_FILE, h: process.env.HOME };
    process.env.GTM_DECISIONS_FILE = f;
    process.env.GTM_PRE_PII_FILE = pass(ok);
    process.env.HOME = mkdtempSync(path.join(tmpdir(), "gtm-home-"));
    try {
      expect(() => assertPiiGate(target, { now })).toThrow(/no G-PII decision/);
    } finally {
      for (const [k, v] of [["GTM_DECISIONS_FILE", before.d], ["GTM_PRE_PII_FILE", before.p], ["HOME", before.h]] as const) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });
});

describe("recordGPii", () => {
  it("stores the choice with the database it was made for (key g-pii, mode 600)", async () => {
    const { readDecisions, recordGPii } = await import("../../scripts/lib/decisions");
    const f = path.join(mkdtempSync(path.join(tmpdir(), "gtm-dec-")), "decisions.json");
    recordGPii("SCOPED", target, f, now);
    expect(readDecisions(f).gPii).toEqual({ value: "SCOPED", decidedAt: now.toISOString(), ...target });
    expect(() => recordGPii("MAYBE", target, f, now)).toThrow(/g-pii must be one of/);
  });
});
