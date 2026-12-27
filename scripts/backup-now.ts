// pnpm backup:now — a production backup made from the Mac right now (before db:migrate:prod
// and migrate-excel --target production run it for you; also by hand before risky work).
// Same format as the daily Vercel Cron backup (src/server/backup): one snapshot read as the
// read-only gtm_backup role (direct host, TLS verify-full, channel binding), encrypted with
// the public key from Keychain (gtm-backup-public-key), written to ~/GTM-backups
// (FileVault on, mode 600). Before the first migration (no schema gtm) it skips and exits 0.
import { Client } from "pg";
import { encryptBackup } from "../src/server/backup/envelope";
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
  const publicKey = keychainPassword(KEYCHAIN.backupPublicKey);
  const client = new Client(productionPoolConfig(env, "gtm_backup", keychainPassword(KEYCHAIN.backup)));
  await client.connect();
  try {
    const now = new Date();
    const backup = await backupDatabase(client, { now, host: env.directHost });
    if (!backup) {
      console.log("Schema gtm does not exist yet (before the first migration): nothing to back up, skipping.");
      appendEvidence("backup", "skipped: schema gtm does not exist yet");
      return;
    }
    const name = `gtm-${now.toISOString().replace(/[:.]/g, "-")}.gtmbak`;
    const file = writeBackupFile(name, encryptBackup(serializeBackup(backup), publicKey, now));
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
