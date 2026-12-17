// B-4 PII canary: real-data commands report only counts, labels, row numbers,
// HMACs and character classes. A fake pipeline over marker data must leak nothing;
// each classic mistake (raw print, raw evidence dump, unhandled error message,
// free text through the logger) must be caught by the harness.
import { randomBytes } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { charClasses, count, createDiagnostics, firstDiff, hmac, label, row } from "../../scripts/lib/diagnostics";
import { createLogger, redactText } from "@/server/log";
import { MARKER, MARKERS, canaryRows, findLeaks, runCanary } from "../support/pii-canary";

const root = path.resolve(import.meta.dirname, "../..");
let dir: string;
let fixture: string;

beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "gtm-canary-fixture-"));
  fixture = path.join(dir, "fixture.json");
  await writeFile(fixture, JSON.stringify({ rows: canaryRows(), hmacKey: randomBytes(32).toString("hex") }));
});
afterAll(() => rm(dir, { recursive: true, force: true }));

const pipeline = (...extra: string[]) =>
  runCanary({ command: path.join(root, "node_modules/.bin/tsx"), args: ["tests/support/canary-pipeline.ts", fixture, ...extra], cwd: root });

describe("PII canary (B-4)", () => {
  it("the clean pipeline reports diffs and writes evidence without any marker", async () => {
    const r = await pipeline();
    expect(r.code).toBe(0);
    expect(r.leaks).toEqual([]);
    expect(r.stdout).toMatch(/^diff fn=company at=row:2 py=\S/m);
    expect(r.stdout).toMatch(/cell_parse_failed error=Error code=none/);
    expect(r.stdout).toMatch(/summary rows=5 diffs=\d+/);
    expect(r.evidenceFiles.some((f) => f.startsWith("canary-pipeline-"))).toBe(true);
  }, 30_000);

  it.each([
    ["stdout", "stdout"],
    ["evidence", "file:leaky-dump.json"],
    ["error", "stderr"],
    ["logger-free-text", "stdout"],
  ])("catches the --leak %s mistake", async (mode, where) => {
    const r = await pipeline("--leak", mode);
    expect(r.leaks.map((l) => l.where)).toContain(where);
  }, 30_000);

  it("finds markers in NFD, case and escaped forms", () => {
    expect(findLeaks("x", MARKERS[1].normalize("NFD"))).toHaveLength(1);
    expect(findLeaks("x", MARKER.toLowerCase())).toHaveLength(1);
    expect(findLeaks("x", JSON.stringify(MARKERS[1]).replace(/[\u0080-￿]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`))).toHaveLength(1);
    expect(findLeaks("x", encodeURIComponent(MARKERS[2]))).toHaveLength(1);
    expect(findLeaks("x", "nothing here")).toEqual([]);
  });
});

describe("diagnostic printer", () => {
  it("accepts only SafeValues", () => {
    const lines: string[] = [];
    const d = createDiagnostics({ out: (l) => lines.push(l) });
    expect(() => d.line("diff", { company: "Acme" as never })).toThrow(/not a SafeValue/);
    expect(() => label("Acme Pty Ltd")).toThrow();
    expect(() => row(0)).toThrow();
    expect(() => hmac("x", "short")).toThrow();
    d.line("diff", { at: row(7), n: count(3), fn: label("country_norm") });
    expect(lines).toEqual(["diff at=row:7 n=3 fn=country_norm"]);
  });

  it("character classes, first diff and hmac reveal no value", () => {
    expect(charClasses("Công ty").text).toBe("Lu1 Ll1 Mn1 Ll2 Zs1 Ll2");
    expect(charClasses("Công ty", "NFC").text).toBe("Lu1 Ll3 Zs1 Ll2");
    expect(charClasses("").text).toBe("empty");
    expect(firstDiff("abc", "abd").text).toBe("2");
    expect(firstDiff("abc", "abc").text).toBe("-1");
    const key = "k".repeat(32);
    expect(hmac("secret value", key).text).toMatch(/^h:[0-9a-f]{16}$/);
    expect(hmac("secret value", key).text).toBe(hmac("secret value", key).text);
  });
});

describe("logger (P-5)", () => {
  it("masks emails and phone numbers, drops sensitive keys, reports errors by class and code", () => {
    const out: string[] = [];
    const l = createLogger({ info: (x) => out.push(x), error: (x) => out.push(x) });
    l.info("import_done", { note: "mail synthetic.person@example.com or call +61 400 000 123", rows: 5, password: "hunter2-hunter2", userEmail: "a@b.co" });
    l.error("commit_failed", Object.assign(new Error("duplicate value synthetic.person@example.com"), { code: "23505" }));
    const all = out.join("\n");
    expect(all).not.toMatch(/synthetic\.person@example\.com|400 000 123|hunter2|a@b\.co/);
    expect(JSON.parse(out[0]!)).toEqual({ event: "import_done", note: "mail [email] or call [phone]", rows: 5, password: "[redacted]", userEmail: "[redacted]" });
    expect(JSON.parse(out[1]!)).toEqual({ event: "commit_failed", errorName: "Error", errorCode: "23505" });
    expect(() => l.info("Bad Event")).toThrow();
    expect(redactText(`token ${"a".repeat(40)}`)).toBe("token [token]");
  });
});
