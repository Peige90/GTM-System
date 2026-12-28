// Noticing failed backups (G6 review S4/C1) and the pinned backup keys (S3): backup:status from Blob names only
// (FAIL when the newest daily file is older than 2 days; future-dated names ignored), its record for the doctor,
// the doctor rows (status record, local copy age, the Blob store connection by BLOB_STORE_ID, keys vs trust.ts).
import { mkdtempSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { backupStatus, readStatusRecord, writeStatusRecord } from "../../scripts/lib/backup-status";
import { checkBackupPins, checkBackupStatus, checkBlobStoreIdEnv, checkBlobStoreVar, checkLocalBackupCopy } from "../../scripts/setup/checks";

const day = (d: string) => `gtm-backups/gtm-${d}.gtmbak`;
const now = new Date("2027-05-10T08:00:00Z");

describe("backup:status", () => {
  it("PASS within 2 days, FAIL older or none; counts backup names only; future names ignored", () => {
    expect(backupStatus([day("2027-05-09"), day("2027-05-08"), "gtm-backups/readme.txt"], now)).toMatchObject({ ok: true, count: 2, newest: "2027-05-09", ageDays: 1 });
    expect(backupStatus([day("2027-05-08")], now)).toMatchObject({ ok: true, ageDays: 2 });
    expect(backupStatus([day("2027-05-07")], now)).toMatchObject({ ok: false, ageDays: 3 });
    expect(backupStatus([], now)).toMatchObject({ ok: false, count: 0, newest: null });
    expect(backupStatus([day("2027-05-01"), day("2099-01-01")], now)).toMatchObject({ ok: false, newest: "2027-05-01", count: 1 });
  });
  it("the record (mode 600) is what the doctor reads", () => {
    const f = path.join(mkdtempSync(path.join(tmpdir(), "gtm-bs-")), "cfg", "backup-status.json");
    const s = backupStatus([day("2027-05-09")], now);
    writeStatusRecord(s, f);
    expect(statSync(f).mode & 0o777).toBe(0o600);
    expect(readStatusRecord(f)).toEqual(s);
    expect(readStatusRecord(path.join(path.dirname(f), "missing.json"))).toBeNull();
  });
});

describe("doctor rows", () => {
  it("status record: TODO never checked, FAIL stale backups, WARN old record, PASS", () => {
    expect(checkBackupStatus(null, now, 8).status).toBe("TODO");
    expect(checkBackupStatus(backupStatus([day("2027-05-01")], now), now, 8).status).toBe("FAIL");
    expect(checkBackupStatus({ ...backupStatus([day("2027-04-20")], new Date("2027-04-21T00:00:00Z")) }, now, 8).status).toBe("WARN");
    expect(checkBackupStatus(backupStatus([day("2027-05-09")], now), now, 8)).toMatchObject({ status: "PASS", detail: "1 file(s), newest 2027-05-09" });
  });
  it("local copy: WARN when none or older than 7 days", () => {
    expect(checkLocalBackupCopy(null, 7).status).toBe("WARN");
    expect(checkLocalBackupCopy(9.2, 7).status).toBe("WARN");
    expect(checkLocalBackupCopy(1.5, 7).status).toBe("PASS");
  });
  it("prod.env GTM_BLOB_STORE_ID: TODO while missing, PASS naming the download host", () => {
    expect(checkBlobStoreIdEnv(undefined).status).toBe("TODO");
    expect(checkBlobStoreIdEnv("abcd1234efgh")).toMatchObject({ status: "PASS", detail: "abcd1234efgh.private.blob.vercel-storage.com" });
  });
  it("Blob store (OIDC): TODO without BLOB_STORE_ID in Production, FAIL when connected elsewhere too, FAIL while a static token exists", () => {
    expect(checkBlobStoreVar([]).status).toBe("TODO");
    expect(checkBlobStoreVar([{ key: "BLOB_STORE_ID", targets: ["preview"] }]).status).toBe("TODO");
    expect(checkBlobStoreVar([{ key: "BLOB_STORE_ID", targets: ["production"] }]).status).toBe("PASS");
    expect(checkBlobStoreVar([{ key: "BLOB_STORE_ID", targets: ["production", "preview", "development"] }])).toMatchObject({ status: "FAIL", detail: expect.stringMatching(/preview, development.*delete or plant backups by OIDC/), fix: "Vercel > Storage > backup store > Projects: Production only" });
    expect(checkBlobStoreVar([{ key: "BLOB_STORE_ID", targets: ["production"] }, { key: "BLOB_WEBHOOK_PUBLIC_KEY", targets: ["production", "preview"] }]).status).toBe("FAIL");
    expect(checkBlobStoreVar([{ key: "BLOB_STORE_ID", targets: ["production"] }, { key: "BLOB_READ_WRITE_TOKEN", targets: ["production"] }]).status).toBe("FAIL");
  });
  it("backup keys vs trust.ts: TODO when nothing pinned, FAIL on any difference, PASS when all match", () => {
    const pinned = { encryptionKeyId: "0123456789abcdef", signerIds: ["aaaaaaaaaaaaaaaa", "bbbbbbbbbbbbbbbb"] };
    expect(checkBackupPins({ encryptionKeyId: null, cronSignerId: null, macSignerId: null }, { encryptionKeyId: null, signerIds: [] }).status).toBe("TODO");
    expect(checkBackupPins({ encryptionKeyId: "0123456789abcdef", cronSignerId: "aaaaaaaaaaaaaaaa", macSignerId: "bbbbbbbbbbbbbbbb" }, pinned).status).toBe("PASS");
    expect(checkBackupPins({ encryptionKeyId: "ffffffffffffffff", cronSignerId: "aaaaaaaaaaaaaaaa", macSignerId: "bbbbbbbbbbbbbbbb" }, pinned)).toMatchObject({ status: "FAIL", detail: expect.stringMatching(/encryption key id ffffffffffffffff ≠ pinned/) });
    expect(checkBackupPins({ encryptionKeyId: "0123456789abcdef", cronSignerId: "cccccccccccccccc", macSignerId: null }, pinned).detail).toMatch(/cron signer cccccccccccccccc not pinned; mac signer missing not pinned/);
  });
});
