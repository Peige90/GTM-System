// pnpm backup:pull [--date YYYY-MM-DD] — fetch the newest (or a named) daily backup from the
// private Vercel Blob store into ~/GTM-backups (FileVault on, mode 600), then decrypt it with
// the Keychain private key (macOS asks) and check it whole (every table's rows + sha256).
// The store is reached through the app (POST /api/backup/access at prod.env GTM_PROD_URL, signed
// with Keychain gtm-backup-access-key; macOS asks) and a 10-minute presigned download.
// Writes nothing anywhere else.
import { pullBackup, assertFileVault, describeBackup } from "./lib/backup-files";
import { remoteBackupStore } from "./lib/backup-remote";
import { KEYCHAIN, assertProductionPrefix, keychainPassword } from "./lib/keychain";
import { loadProdEnv } from "./lib/prod-env";

async function main() {
  assertProductionPrefix();
  assertFileVault();
  const i = process.argv.indexOf("--date");
  const date = i === -1 ? undefined : process.argv[i + 1];
  if (date !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error("--date needs YYYY-MM-DD.");
  const env = loadProdEnv();
  if (!env.blobStoreId) throw new Error("prod.env has no GTM_BLOB_STORE_ID (the backup store id, Vercel > Storage > the store): add it (SETUP.md phase 2).");
  const store = remoteBackupStore({ appUrl: env.url, key: keychainPassword(KEYCHAIN.backupAccessKey), blobStoreId: env.blobStoreId });
  const r = await pullBackup(store, { date, privateKey: () => keychainPassword(KEYCHAIN.backupPrivateKey) });
  console.log(`Fetched ${r.file} (${r.bytes} bytes; ${r.count} backups in the store), signed by ${r.signer} at ${r.createdAt} — whole: ${describeBackup(r.backup)}`);
  console.log(`Restore test: pnpm restore ${r.file}`);
}

main().catch((err: unknown) => {
  console.error(`backup:pull FAILED: ${err instanceof Error ? err.message : "unknown error"}`);
  process.exitCode = 1;
});
