// pnpm backup:status — is the daily backup running? Lists the private Blob store with the
// Keychain token gtm-blob-token (macOS asks), prints the number of backup files, the newest
// date and the newest file's SIGNED time and signer (signature checked against the pinned keys;
// nothing is decrypted). FAILs (exit 1) when the newest is older than 2 days, unsigned, signed by
// an unknown key, or signed on another day than its name says (an old file re-uploaded).
// Run it weekly (docs/operations.md §1); setup:doctor reads the recorded result.
import { BACKUP_NAME_RE, BACKUP_PREFIX, blobStore } from "../src/server/backup/store";
import { MAX_BACKUP_AGE_DAYS, backupStatus, withNewestSignature, writeStatusRecord } from "./lib/backup-status";
import { KEYCHAIN, assertProductionPrefix, keychainPassword } from "./lib/keychain";

async function main(): Promise<number> {
  assertProductionPrefix();
  const store = blobStore({ token: keychainPassword(KEYCHAIN.blobToken) });
  const names = (await store.list(BACKUP_PREFIX)).map((b) => b.pathname);
  const base = backupStatus(names, new Date());
  const newestPath = base.newest ? names.find((p) => BACKUP_NAME_RE.exec(p)?.[1] === base.newest) ?? null : null;
  const s = withNewestSignature(base, newestPath, newestPath ? await store.get(newestPath) : null);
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
