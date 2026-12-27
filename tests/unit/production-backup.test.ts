// migrate-excel --target production backs up first (PLAN M7.4, G6; app-written encrypted backup, user decision
// 27/12): no backup key in Keychain, or a backup that does not exit 0, refuses before anything is loaded.
import { describe, expect, it } from "vitest";
import { backupBeforeLoad } from "../../scripts/lib/production-backup";

describe("backupBeforeLoad", () => {
  it("refuses without the backup key, without starting the backup", async () => {
    let runs = 0;
    const err = await backupBeforeLoad({ hasBackupKey: () => false, runBackup: async () => (runs++, 0) }).catch((e: Error) => e);
    expect(String(err)).toMatch(/Refusing to load production without a backup first: Keychain has no gtm-backup-public-key\. Run pnpm setup:keychain --backup-key.*Nothing was loaded\./);
    expect(runs).toBe(0);
  });

  it("refuses when the backup exits non-zero (FileVault off, Keychain denied, connection error)", async () => {
    await expect(backupBeforeLoad({ hasBackupKey: () => true, runBackup: async () => 1 })).rejects.toThrow(/backup failed \(exit 1\)\. Nothing was loaded\./);
  });

  it("continues only after a backup that exits 0", async () => {
    const order: string[] = [];
    await backupBeforeLoad({ hasBackupKey: () => (order.push("key"), true), runBackup: async () => (order.push("backup"), 0) });
    expect(order).toEqual(["key", "backup"]);
  });
});
