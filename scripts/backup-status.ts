// pnpm backup:status — is the daily backup running? Lists the private Blob store through the app
// (POST /api/backup/access at prod.env GTM_PROD_URL, signed with Keychain gtm-backup-access-key;
// macOS asks), prints the number of backup files, the newest date and the newest file's SIGNED
// time and signer (signature checked against the pinned keys; nothing is decrypted). FAILs (exit 1)
// when the newest is older than 2 days, unsigned, signed by an unknown key, or signed on another
// day than its name says (an old file re-uploaded).
// Run it weekly (docs/operations.md §1); setup:doctor reads the recorded result.
import { MAX_BACKUP_AGE_DAYS, storeStatus, writeStatusRecord } from "./lib/backup-status";
import { remoteBackupStore } from "./lib/backup-remote";
import { KEYCHAIN, assertProductionPrefix, keychainPassword } from "./lib/keychain";
import { loadProdEnv } from "./lib/prod-env";

async function main(): Promise<number> {
  assertProductionPrefix();
  const env = loadProdEnv();
  if (!env.blobStoreId) throw new Error("prod.env has no GTM_BLOB_STORE_ID (the backup store id, Vercel > Storage > the store): add it (SETUP.md phase 2).");
  const store = remoteBackupStore({ appUrl: env.url, key: keychainPassword(KEYCHAIN.backupAccessKey), blobStoreId: env.blobStoreId });
  const s = await storeStatus(store, new Date());
  writeStatusRecord(s);
  console.log(`${s.ok ? "PASS" : "FAIL"}  daily backups: ${s.count} file(s), newest ${s.newest ?? "none"}${s.ageDays === null ? "" : ` (${s.ageDays} day(s) old; limit ${MAX_BACKUP_AGE_DAYS})`}${s.newestSignedAt ? `, signed by ${s.signer} at ${s.newestSignedAt}` : ""}${s.problem ? ` — ${s.problem}` : ""}`);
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
