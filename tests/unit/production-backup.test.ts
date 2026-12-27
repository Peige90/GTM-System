// migrate-excel --target production backs up first (PLAN M7.4, G6): no pg_dump, or a backup that does not exit 0,
// refuses before anything is loaded; the message says what to install (SETUP U6).
import { describe, expect, it } from "vitest";
import { backupBeforeLoad } from "../../scripts/lib/production-backup";
import { PG_TOOLS_HINT, tool } from "../../tools/backup/lib";

describe("backupBeforeLoad", () => {
  it("refuses when pg_dump is missing, without starting the backup", async () => {
    let runs = 0;
    const err = await backupBeforeLoad({
      findPgDump: () => {
        throw new Error(`pg_dump not found. ${PG_TOOLS_HINT}`);
      },
      runBackup: async () => (runs++, 0),
    }).catch((e: Error) => e);
    expect(String(err)).toMatch(/Refusing to load production without a backup first: pg_dump not found\. Install libpq \/ postgresql@17.*\(SETUP U6\)\. Nothing was loaded\./);
    expect(runs).toBe(0);
  });

  it("refuses when the backup exits non-zero (FileVault off, Keychain denied, pg_dump error)", async () => {
    await expect(backupBeforeLoad({ findPgDump: () => "/x/pg_dump", runBackup: async () => 1 })).rejects.toThrow(/backup failed \(exit 1\)\. Nothing was loaded\./);
  });

  it("continues only after a backup that exits 0", async () => {
    const order: string[] = [];
    await backupBeforeLoad({ findPgDump: () => (order.push("find"), "/x/pg_dump"), runBackup: async () => (order.push("backup"), 0) });
    expect(order).toEqual(["find", "backup"]);
  });

  it("tool() names the install step when a tool is not on any known path", () => {
    const before = process.env.GTM_PG_RESTORE;
    process.env.GTM_PG_RESTORE = "/nonexistent/pg_restore";
    try {
      let found: string | null = null;
      try {
        found = tool("pg_restore");
      } catch (e) {
        expect(String(e)).toContain(`pg_restore not found. ${PG_TOOLS_HINT}`);
      }
      // On a Mac after U6 (or CI with the PGDG client) a Homebrew/client path answers instead: then it is a real binary.
      if (found) expect(found).toMatch(/pg_restore$/);
    } finally {
      if (before === undefined) delete process.env.GTM_PG_RESTORE;
      else process.env.GTM_PG_RESTORE = before;
    }
  });
});
