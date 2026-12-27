// pnpm backup:status — is the daily backup running? Lists the private Blob store with the
// Keychain token gtm-blob-token (macOS asks), prints the number of backup files and the newest
// date only (no contents), FAILs (exit 1) when the newest is older than 2 days. Run it weekly
// (docs/operations.md §1); setup:doctor reads the recorded result.
import { BACKUP_PREFIX, blobStore } from "../src/server/backup/store";
import { MAX_BACKUP_AGE_DAYS, backupStatus, writeStatusRecord } from "./lib/backup-status";
import { KEYCHAIN, assertProductionPrefix, keychainPassword } from "./lib/keychain";

async function main(): Promise<number> {
  assertProductionPrefix();
  const store = blobStore({ token: keychainPassword(KEYCHAIN.blobToken) });
  const s = backupStatus((await store.list(BACKUP_PREFIX)).map((b) => b.pathname), new Date());
  writeStatusRecord(s);
  console.log(`${s.ok ? "PASS" : "FAIL"}  daily backups: ${s.count} file(s), newest ${s.newest ?? "none"}${s.ageDays === null ? "" : ` (${s.ageDays} day(s) old; limit ${MAX_BACKUP_AGE_DAYS})`}`);
  if (!s.ok) console.log("      fix: Vercel > project > Logs, filter /api/cron/daily for cron_backup_failed; check GTM_BACKUP_* variables and the Blob store connection (SETUP.md phase 5b).");
  return s.ok ? 0 : 1;
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (err: unknown) => {
    console.error(`backup:status FAILED: ${err instanceof Error ? err.message : "unknown error"}`);
    process.exitCode = 1;
  },
);
