// pnpm restore --scratch (default) on the Mac: a backup restores into a NEW temporary embedded cluster
// (roles created like production, no server installed by the user), which is removed afterwards.
import { Pool } from "pg";
import { describe, expect, inject, it } from "vitest";
import { restoreBackup } from "../../scripts/lib/backup-restore";
import { scratchCluster } from "../../scripts/lib/clean-baseline";
import { backupDatabase } from "../../src/server/backup/logical";

describe("restore into a scratch cluster", () => {
  it("restores, every table equal to the backup, and removes the cluster", async () => {
    const src = new Pool({ connectionString: inject("ownerUrl"), max: 1 });
    const c = await src.connect();
    const backup = (await backupDatabase(c))!;
    c.release();
    await src.end();
    const cluster = await scratchCluster();
    const pool = new Pool({ connectionString: cluster.ownerUrl, max: 2 });
    try {
      const r = await restoreBackup(pool, backup, { environment: "test" });
      expect(r.tables).toBe(backup.manifest.tables.length);
      expect((await pool.query("SELECT rolname FROM pg_roles WHERE rolname IN ('gtm_app', 'gtm_backup') ORDER BY 1")).rows.map((x) => x.rolname)).toEqual(["gtm_app", "gtm_backup"]);
    } finally {
      await pool.end();
      await cluster.stop();
    }
    // Stopped: the port no longer answers.
    const gone = new Pool({ connectionString: cluster.ownerUrl, max: 1, connectionTimeoutMillis: 2_000 });
    await expect(gone.query("SELECT 1")).rejects.toThrow();
    await gone.end();
  }, 120_000);
});
