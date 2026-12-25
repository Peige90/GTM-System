import { spawnSync } from "node:child_process";
import path from "node:path";
import { describe, expect, it } from "vitest";
import "../support/test-db";

// Guards the 25/12 fix: importing the test-database helper (which loads
// embedded-postgres → async-exit-hook) must not leave a beforeExit handler that
// forces exit code 0 over a failing run.
describe("test runs keep their exit code", () => {
  it("leaves no async-exit-hook beforeExit/exit listener after importing test-db", () => {
    const left = [...process.listeners("beforeExit"), ...process.listeners("exit")].filter((l) => {
      const src = Function.prototype.toString.call(l);
      return src.includes("eventFilters") && src.includes("exit(");
    });
    expect(left).toHaveLength(0);
  });

  it("a process that imports test-db exits with the code it set, without a shutdown error", () => {
    const root = path.resolve(import.meta.dirname, "../..");
    const r = spawnSync(
      process.execPath,
      ["--import", "tsx", "-e", 'await import("./tests/support/test-db.ts"); process.exitCode = 1;'],
      { cwd: root, encoding: "utf8", timeout: 60_000 },
    );
    expect(r.status).toBe(1);
    expect(r.stderr).not.toMatch(/done is not a function/);
    const ok = spawnSync(process.execPath, ["--import", "tsx", "-e", 'await import("./tests/support/test-db.ts");'], { cwd: root, encoding: "utf8", timeout: 60_000 });
    expect(ok.status).toBe(0);
    expect(ok.stderr).not.toMatch(/done is not a function/);
  }, 90_000);
});
