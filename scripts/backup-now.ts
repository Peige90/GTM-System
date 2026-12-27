// pnpm backup:now — a production backup made from the Mac right now (before db:migrate:prod
// and migrate-excel --target production run it for you; also by hand before risky work).
// Same format as the daily Vercel Cron backup (src/server/backup): one snapshot read as the
// read-only gtm_backup role (direct host, TLS verify-full, channel binding), encrypted with
// the public key from Keychain (gtm-backup-public-key, must be the pinned one) and signed with
// the Mac's signing key (gtm-backup-mac-signing-key), written to ~/GTM-backups
// (FileVault on, mode 600). Before the first migration (no schema gtm) it skips and exits 0.
//   --host <direct host>   read a Neon CHILD BRANCH instead (docs/operations.md §1.2: the branch
//                          made at a point in time before an error; roles and passwords are copied)
import { Client } from "pg";
import { encryptBackup, keyIdOfPublicKey } from "../src/server/backup/envelope";
import { BACKUP_ENCRYPTION_KEY_ID } from "../src/server/backup/trust";
import { backupDatabase, serializeBackup } from "../src/server/backup/logical";
import { assertFileVault, describeBackup, writeBackupFile } from "./lib/backup-files";
import { appendEvidence } from "./lib/evidence";
import { KEYCHAIN, assertProductionPrefix, keychainPassword } from "./lib/keychain";
import { loadProdEnv } from "./lib/prod-env";
import { productionPoolConfig } from "./lib/target-db";

async function main() {
  assertProductionPrefix();
  assertFileVault();
  const env = loadProdEnv();
  const i = process.argv.indexOf("--host");
  const host = i === -1 ? env.directHost : process.argv[i + 1];
  if (!host || !/^[a-z0-9-]+(\.[a-z0-9-]+)+\.neon\.tech$/.test(host) || host.includes("-pooler")) throw new Error("--host must be the DIRECT host of a Neon branch (…neon.tech, no -pooler).");
  const publicKey = keychainPassword(KEYCHAIN.backupPublicKey);
  if (!BACKUP_ENCRYPTION_KEY_ID || keyIdOfPublicKey(publicKey) !== BACKUP_ENCRYPTION_KEY_ID) throw new Error("gtm-backup-public-key is not the key pinned in src/server/backup/trust.ts (pnpm setup:keychain --backup-key, then commit).");
  const client = new Client(productionPoolConfig(env, "gtm_backup", keychainPassword(KEYCHAIN.backup), host));
  await client.connect();
  try {
    const now = new Date();
    const backup = await backupDatabase(client, { now, host });
    if (!backup) {
      console.log("Schema gtm does not exist yet (before the first migration): nothing to back up, skipping.");
      appendEvidence("backup", "skipped: schema gtm does not exist yet");
      return;
    }
    const name = `gtm-${now.toISOString().replace(/[:.]/g, "-")}${host === env.directHost ? "" : "-branch"}.gtmbak`;
    const file = writeBackupFile(name, encryptBackup(serializeBackup(backup), { publicKey, signingKey: keychainPassword(KEYCHAIN.backupMacSigningKey) }, now));
    appendEvidence("backup", `ok ${name} ${describeBackup(backup)}`);
    console.log(`Backup written: ${file} — ${describeBackup(backup)}`);
  } finally {
    await client.end();
  }
}

main().catch((err: unknown) => {
  console.error(`Backup FAILED: ${err instanceof Error ? err.message : "unknown error"}`);
  process.exitCode = 1;
});
