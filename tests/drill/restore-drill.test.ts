// P-11 restore drill (PLAN M0.10, build plan G6) with the real pg_dump / pg_restore:
// backup as gtm_backup → restore into a new database (manifest counts + sha256) →
// post-rebuild → one approved account (the admin), data_version above the source,
// P-6 PASS. Without pg_dump / pg_restore it fails with the install step (SETUP U6).
import { randomBytes } from "node:crypto";
import { describe, expect, inject, it } from "vitest";
import { restoreDrill } from "../../scripts/lib/restore-drill";

describe("restore drill (P-11, AC-19)", () => {
  it("backup → restore into a new database → post-rebuild keeps only the admin, raises data_version, P-6 passes", async () => {
    const lines: string[] = [];
    const r = await restoreDrill({
      ownerUrl: inject("ownerUrl"),
      backupPassword: decodeURIComponent(new URL(inject("backupUrl")).password),
      authSecret: randomBytes(32).toString("hex"),
      log: (l) => lines.push(l),
    });
    console.info(JSON.stringify({ event: "restore_drill", ...r, p6: r.p6.length, log: lines }));
    expect(r.tables).toBeGreaterThan(20);
    expect(r.rows).toBeGreaterThan(5_000);
    expect(r.usersBefore).toBe(5);
    expect(r.approvedAfter).toBe(1);
    expect(r.disabledAfter).toBe(4);
    expect(r.sessionsAfter).toBe(0);
    expect(r.dataVersionAfter).toBeGreaterThan(r.dataVersionSource);
    expect(r.p6.every((l) => l.startsWith("PASS"))).toBe(true);
  });
});
