// setup:decide storage (build plan §3.2): ~/.config/gtm/decisions.json, mode 600.
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { decisionsPath, readDecisions, recordIntegrationScope } from "../../scripts/lib/decisions";

const dir = mkdtempSync(path.join(tmpdir(), "gtm-decisions-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("decisions.json", () => {
  it("is empty before any decision", () => {
    expect(readDecisions(path.join(dir, "none.json"))).toEqual({});
  });

  it("records integration-scope with a timestamp, mode 600, and replaces an earlier choice", () => {
    const file = path.join(dir, "sub", "decisions.json");
    const first = recordIntegrationScope("all-envs-accepted", file, new Date("2026-12-17T10:00:00Z"));
    expect(first).toEqual({ integrationScope: { value: "all-envs-accepted", decidedAt: "2026-12-17T10:00:00.000Z" } });
    expect(statSync(file).mode & 0o777).toBe(0o600);
    recordIntegrationScope("production-only", file, new Date("2026-12-18T08:00:00Z"));
    expect(readDecisions(file)).toEqual({ integrationScope: { value: "production-only", decidedAt: "2026-12-18T08:00:00.000Z" } });
    expect(JSON.parse(readFileSync(file, "utf8")).integrationScope.value).toBe("production-only");
  });

  it("refuses unknown values, a loose mode and malformed content", () => {
    expect(() => recordIntegrationScope("everything", path.join(dir, "x.json"))).toThrow(/production-only, all-envs-accepted/);
    const loose = path.join(dir, "loose.json");
    writeFileSync(loose, JSON.stringify({ integrationScope: { value: "production-only", decidedAt: "x" } }));
    chmodSync(loose, 0o644);
    expect(() => readDecisions(loose)).toThrow(/mode 600/);
    const bad = path.join(dir, "bad.json");
    writeFileSync(bad, "{nope", { mode: 0o600 });
    expect(() => readDecisions(bad)).toThrow(/not valid JSON/);
    const wrong = path.join(dir, "wrong.json");
    writeFileSync(wrong, JSON.stringify({ integrationScope: { value: "maybe", decidedAt: "x" } }), { mode: 0o600 });
    expect(() => readDecisions(wrong)).toThrow(/invalid/);
  });

  it("writes through a random temp name (exclusive create) and leaves no temp file behind", () => {
    const sub = path.join(dir, "tmpcheck");
    const file = path.join(sub, "decisions.json");
    recordIntegrationScope("production-only", file);
    recordIntegrationScope("all-envs-accepted", file);
    expect(readdirSync(sub)).toEqual(["decisions.json"]);
    // A file planted where an old fixed temp name would be is never touched.
    writeFileSync(path.join(sub, `decisions.json.tmp-${process.pid}`), "planted");
    recordIntegrationScope("production-only", file);
    expect(readFileSync(path.join(sub, `decisions.json.tmp-${process.pid}`), "utf8")).toBe("planted");
  });

  it("makes ~/.config/gtm mode 700 when it uses the default path; leaves an overridden directory alone", () => {
    const prevHome = process.env.HOME;
    const prevFile = process.env.GTM_DECISIONS_FILE;
    const home = path.join(dir, "home");
    mkdirSync(path.join(home, ".config", "gtm"), { recursive: true, mode: 0o755 });
    chmodSync(path.join(home, ".config", "gtm"), 0o755);
    process.env.HOME = home;
    delete process.env.GTM_DECISIONS_FILE;
    try {
      recordIntegrationScope("all-envs-accepted");
      expect(statSync(path.join(home, ".config", "gtm")).mode & 0o777).toBe(0o700);
      expect(statSync(path.join(home, ".config", "gtm", "decisions.json")).mode & 0o777).toBe(0o600);
    } finally {
      process.env.HOME = prevHome;
      if (prevFile === undefined) delete process.env.GTM_DECISIONS_FILE;
      else process.env.GTM_DECISIONS_FILE = prevFile;
    }
    const other = path.join(dir, "other");
    mkdirSync(other, { mode: 0o755 });
    chmodSync(other, 0o755);
    recordIntegrationScope("production-only", path.join(other, "d.json"));
    expect(statSync(other).mode & 0o777).toBe(0o755);
  });

  it("GTM_DECISIONS_FILE overrides the default path", () => {
    const prev = process.env.GTM_DECISIONS_FILE;
    process.env.GTM_DECISIONS_FILE = path.join(dir, "env.json");
    try {
      expect(decisionsPath()).toBe(path.join(dir, "env.json"));
    } finally {
      if (prev === undefined) delete process.env.GTM_DECISIONS_FILE;
      else process.env.GTM_DECISIONS_FILE = prev;
    }
  });
});
