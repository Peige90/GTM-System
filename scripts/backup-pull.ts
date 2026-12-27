// pnpm backup:pull [--date YYYY-MM-DD] — fetch the newest (or a named) daily backup from the
// private Vercel Blob store into ~/GTM-backups (FileVault on, mode 600), then decrypt it with
// the Keychain private key (macOS asks) and check it whole (every table's rows + sha256).
// Token: Keychain gtm-blob-token (pnpm setup:keychain --blob-token). Writes nothing anywhere else.
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { BACKUP_NAME_RE, BACKUP_PREFIX, blobStore } from "../src/server/backup/store";
import { BACKUP_DIR, assertFileVault, checkSignedName, describeBackup, openBackupFile, writeBackupFile } from "./lib/backup-files";
import { KEYCHAIN, assertProductionPrefix, keychainPassword } from "./lib/keychain";

async function main() {
  assertProductionPrefix();
  assertFileVault();
  const i = process.argv.indexOf("--date");
  const date = i === -1 ? undefined : process.argv[i + 1];
  if (date !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error("--date needs YYYY-MM-DD.");
  const store = blobStore({ token: keychainPassword(KEYCHAIN.blobToken) });
  const names = (await store.list(BACKUP_PREFIX)).map((b) => b.pathname).filter((p) => BACKUP_NAME_RE.test(p)).sort();
  if (!names.length) throw new Error("No backup in the store yet.");
  const pick = date ? names.find((p) => BACKUP_NAME_RE.exec(p)![1] === date) : names.at(-1);
  if (!pick) throw new Error(`No backup for ${date}. Newest: ${BACKUP_NAME_RE.exec(names.at(-1)!)![1]}.`);
  const bytes = await store.get(pick);
  if (!bytes) throw new Error("The backup could not be read from the store.");
  const name = path.basename(pick);
  // Signature and signed date before the file is kept: an old backup re-uploaded under a newer name is refused.
  checkSignedName(pick, bytes);
  const target = path.join(BACKUP_DIR, name);
  const file = existsSync(target) && Buffer.compare(readFileSync(target), Buffer.from(bytes)) === 0 ? target : writeBackupFile(name, bytes);
  const { backup, signer, createdAt } = openBackupFile(file, keychainPassword(KEYCHAIN.backupPrivateKey));
  console.log(`Fetched ${file} (${bytes.byteLength} bytes; ${names.length} backups in the store), signed by ${signer} at ${createdAt} — whole: ${describeBackup(backup)}`);
  console.log(`Restore test: pnpm restore ${file}`);
}

main().catch((err: unknown) => {
  console.error(`backup:pull FAILED: ${err instanceof Error ? err.message : "unknown error"}`);
  process.exitCode = 1;
});
