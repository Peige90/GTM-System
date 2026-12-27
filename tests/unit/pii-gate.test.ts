// G-PII in code (build plan §3.4): production writes need the recorded choice and a fresh pre-pii PASS for the same database.
import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { assertPiiGate, readPrePiiKey, readRotations, recordRotation, removePrePiiPass, signPass, signRotation, writePrePiiPass } from "../../scripts/lib/pii-gate";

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
const KEY = "k".repeat(48);
/** Rotation entries signed like setup:roles --rotate signs them (gtm-pre-pii-key). */
const rot = (role: string, e: { at: string; host: string; database: string }) => ({ ...e, mac: signRotation(role, e, KEY) });
const rotations = { gtm_app: rot("gtm_app", { at: "2027-04-30T10:00:00Z", ...target }), gtm_backup: rot("gtm_backup", { at: "2027-05-01T09:10:00Z", ...target }) };
const key = () => KEY;
/** A record signed like check:db --pre-pii signs it (fields other than mac can be overridden before signing). */
const signed = (v: { result?: string; at?: string; host?: string; database?: string } = {}) => {
  const u = { result: "PASS" as const, at: "2027-05-01T09:30:00Z", ...target, ...v } as { result: "PASS"; at: string; host: string; database: string };
  return { ...u, mac: signPass(u, KEY) };
};
const ok = signed();

describe("assertPiiGate", () => {
  it("passes only with the decision and a PASS younger than 60 minutes for this database", () => {
    expect(() => assertPiiGate(target, { rotations, decisions: decided, passFile: pass(ok), now, key })).not.toThrow();
    expect(() => assertPiiGate(target, { rotations, decisions: {}, passFile: pass(ok), now, key })).toThrow(/G-PII/);
    expect(() => assertPiiGate(target, { rotations, decisions: decided, passFile: path.join(dir, "missing.json"), now, key })).toThrow(/pre-pii/);
    expect(() => assertPiiGate(target, { rotations, decisions: decided, passFile: pass(signed({ at: "2027-05-01T08:00:00Z" })), now, key })).toThrow(/older/);
    expect(() => assertPiiGate(target, { rotations, decisions: decided, passFile: pass(signed({ database: "other" })), now, key })).toThrow(/another database/);
    expect(() => assertPiiGate(target, { rotations, decisions: decided, passFile: pass(signed({ result: "FAIL" })), now, key })).toThrow(/pre-pii/);
    expect(() => assertPiiGate(target, { rotations, decisions: decided, passFile: pass(ok, 0o644), now, key })).toThrow(/pre-pii/);
    expect(() => assertPiiGate(target, { rotations, decisions: { gPii: { ...decided.gPii, database: "other" } }, passFile: pass(ok), now, key })).toThrow(/decision was recorded for another database/);
  });

  it("refuses a PASS that is unsigned, signed with another key, or edited after signing (G6 HMAC)", () => {
    const { mac: _mac, ...unsigned } = ok;
    void _mac;
    expect(() => assertPiiGate(target, { rotations, decisions: decided, passFile: pass(unsigned), now, key })).toThrow(/no pnpm check:db --pre-pii PASS/);
    expect(() => assertPiiGate(target, { rotations, decisions: decided, passFile: pass({ ...ok, mac: "0".repeat(64) }), now, key })).toThrow(/not signed/);
    expect(() => assertPiiGate(target, { rotations, decisions: decided, passFile: pass(ok), now, key: () => "o".repeat(48) })).toThrow(/not signed/);
    // Moving the time forward (to dodge the 60-minute rule) or renaming the host breaks the signature.
    expect(() => assertPiiGate(target, { rotations, decisions: decided, passFile: pass({ ...ok, at: "2027-05-01T09:59:00Z" }), now, key })).toThrow(/not signed/);
    expect(() => assertPiiGate({ ...target, host: "ep-y.us-east-2.aws.neon.tech" }, { rotations: { gtm_app: rot("gtm_app", { at: rotations.gtm_app.at, database: target.database, host: "ep-y.us-east-2.aws.neon.tech" }), gtm_backup: rot("gtm_backup", { at: rotations.gtm_backup.at, database: target.database, host: "ep-y.us-east-2.aws.neon.tech" }) }, decisions: { gPii: { ...decided.gPii, host: "ep-y.us-east-2.aws.neon.tech" } }, passFile: pass({ ...ok, host: "ep-y.us-east-2.aws.neon.tech" }), now, key })).toThrow(/not signed/);
    // The key is not read when there is no well-formed PASS at all (no Keychain dialog for nothing).
    let reads = 0;
    expect(() => assertPiiGate(target, { rotations, decisions: decided, passFile: path.join(dir, "missing.json"), now, key: () => (reads++, KEY) })).toThrow(/no pnpm check:db/);
    expect(reads).toBe(0);
  });

  it("writePrePiiPass writes a signed record (mode 600) the gate accepts; removePrePiiPass closes it again", async () => {
    const { statSync, readFileSync } = await import("node:fs");
    const f = path.join(mkdtempSync(path.join(tmpdir(), "gtm-pass-")), "cfg", "pre-pii-pass.json");
    const written = writePrePiiPass(target, KEY, { file: f, now: new Date("2027-05-01T09:45:00Z") });
    expect(statSync(f).mode & 0o777).toBe(0o600);
    expect(statSync(path.dirname(f)).mode & 0o777).toBe(0o700);
    expect(JSON.parse(readFileSync(f, "utf8"))).toEqual(written);
    expect(written).toMatchObject({ result: "PASS", host: target.host, database: target.database });
    expect(readFileSync(f, "utf8")).not.toContain(KEY);
    expect(() => assertPiiGate(target, { rotations, decisions: decided, passFile: f, now, key })).not.toThrow();
    removePrePiiPass(f);
    expect(() => assertPiiGate(target, { rotations, decisions: decided, passFile: f, now, key })).toThrow(/no pnpm check:db --pre-pii PASS/);
  });

  it("readPrePiiKey reads Keychain gtm-pre-pii-key and refuses a short or missing one", () => {
    expect(readPrePiiKey((s) => (s === "gtm-pre-pii-key" ? KEY : ""))).toBe(KEY);
    expect(() => readPrePiiKey(() => "short")).toThrow(/gtm-pre-pii-key/);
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
    expect(readDecisions(f).gPii).toEqual({ value: "SCOPED", decidedAt: now.toISOString(), ...target, note: expect.stringMatching(/Neon console.*branch, API key, compute endpoint/) });
    expect(() => recordGPii("MAYBE", target, f, now)).toThrow(/g-pii must be one of/);
  });
});

describe("G-PII ACCEPT-RISK / SCOPED need fresh rotations of gtm_app and gtm_backup (G6 security S2)", () => {
  const base = { decisions: decided, passFile: pass(ok), now, key };
  it("refuses without, with a stale, or with another database's rotation; RESET-DONE needs none", () => {
    expect(() => assertPiiGate(target, { ...base, rotations: {} })).toThrow(/gtm_app and gtm_backup must be rotated first/);
    expect(() => assertPiiGate(target, { ...base, rotations: { gtm_app: rotations.gtm_app } })).toThrow(/gtm_backup must be rotated first/);
    expect(() => assertPiiGate(target, { ...base, rotations: { ...rotations, gtm_app: rot("gtm_app", { at: "2027-04-20T10:00:00Z", ...target }) } })).toThrow(/gtm_app must be rotated/);
    expect(() => assertPiiGate(target, { ...base, rotations: { ...rotations, gtm_backup: rot("gtm_backup", { at: rotations.gtm_backup.at, host: target.host, database: "other" }) } })).toThrow(/gtm_backup must be rotated/);
    // Unsigned, edited after signing, or signed with another key: not a rotation (G6 re-review).
    const { mac: _m, ...unsigned } = rotations.gtm_app;
    void _m;
    expect(() => assertPiiGate(target, { ...base, rotations: { ...rotations, gtm_app: unsigned } })).toThrow(/gtm_app must be rotated/);
    expect(() => assertPiiGate(target, { ...base, rotations: { ...rotations, gtm_app: { ...rotations.gtm_app, at: "2027-05-01T09:30:00Z" } } })).toThrow(/gtm_app must be rotated/);
    expect(() => assertPiiGate(target, { ...base, key: () => "o".repeat(48), rotations })).toThrow();
    expect(() => assertPiiGate(target, { ...base, decisions: { gPii: { ...decided.gPii, value: "SCOPED" } }, rotations: {} })).toThrow(/under SCOPED/);
    expect(() => assertPiiGate(target, { ...base, rotations })).not.toThrow();
    expect(() => assertPiiGate(target, { ...base, decisions: { gPii: { ...decided.gPii, value: "RESET-DONE" } }, rotations: {} })).not.toThrow();
  });
  it("recordRotation writes ~/.config/gtm/rotations.json style records (mode 600) that readRotations accepts", async () => {
    const { statSync } = await import("node:fs");
    const f = path.join(mkdtempSync(path.join(tmpdir(), "gtm-rot-")), "rotations.json");
    recordRotation("gtm_app", target, KEY, { file: f, now: new Date("2027-05-01T09:00:00Z") });
    recordRotation("gtm_backup", target, KEY, { file: f, now: new Date("2027-05-01T09:05:00Z") });
    expect(statSync(f).mode & 0o777).toBe(0o600);
    const r = readRotations(f);
    expect(r).toEqual({ gtm_app: rot("gtm_app", { at: "2027-05-01T09:00:00.000Z", ...target }), gtm_backup: rot("gtm_backup", { at: "2027-05-01T09:05:00.000Z", ...target }) });
    expect(() => assertPiiGate(target, { ...base, rotations: r })).not.toThrow();
  });
});
