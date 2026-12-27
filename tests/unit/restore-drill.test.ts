// The P-11 drill's tool check (G6): missing pg_dump / pg_restore, or a pg_dump older than the server, fails
// at once with the install step (SETUP U6) instead of a confusing pg_dump error later.
import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { drillTools } from "../../scripts/lib/restore-drill";

const fakePgDump = (version: string) => {
  const f = path.join(mkdtempSync(path.join(tmpdir(), "gtm-fake-pg-")), "pg_dump");
  writeFileSync(f, `#!/bin/sh\necho "pg_dump (PostgreSQL) ${version}"\n`);
  chmodSync(f, 0o755);
  return f;
};

describe("drillTools", () => {
  it("names the install step when a tool is missing", () => {
    expect(() =>
      drillTools(17, (name) => {
        throw new Error(`${name} not found. Install libpq / postgresql@17: brew install libpq postgresql@17 (SETUP U6).`);
      }),
    ).toThrow(/^The restore drill needs pg_dump and pg_restore\. pg_dump not found\. Install libpq \/ postgresql@17.*\(SETUP U6\)\.$/);
  });
  it("refuses a pg_dump older than the server and accepts one at least as new", () => {
    const old = fakePgDump("16.4 (Ubuntu 16.4-1)");
    expect(() => drillTools(17, (n) => (n === "pg_dump" ? old : "/x/pg_restore"))).toThrow(/pg_dump is major 16, older than the server \(17\).*SETUP U6/);
    const ok = fakePgDump("17.2");
    expect(drillTools(17, (n) => (n === "pg_dump" ? ok : "/x/pg_restore"))).toMatchObject({ pgDump: ok, pgRestore: "/x/pg_restore", version: "pg_dump (PostgreSQL) 17.2" });
  });
});
