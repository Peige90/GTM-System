// The production backup that runs before a production write (PLAN M7.4 "script tự backup
// trước", G6): scripts/backup-now.ts as a child process (app-written, encrypted backup into
// ~/GTM-backups; user decision 27/12, no pg_dump), with prod.env handed over explicitly (no
// other variable leaks through). Used by db:migrate:prod and migrate-excel --target production.
import { spawn } from "node:child_process";
import path from "node:path";
import { KEYCHAIN, keychainHas } from "./keychain";
import { childEnvFor, type ProdEnv } from "./prod-env";

const REPO = path.resolve(import.meta.dirname, "../..");

export function productionBackup(env: ProdEnv): Promise<number> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--import", "tsx", path.join(REPO, "scripts/backup-now.ts")], {
      cwd: REPO,
      env: childEnvFor(env),
      stdio: ["ignore", "inherit", "inherit"],
    });
    child.on("error", reject);
    child.on("close", (code) => resolve(code ?? 1));
  });
}

export type BackupDeps = {
  /** The backup public key is in Keychain (pnpm setup:keychain --backup-key); default: the user's keychain. */
  hasBackupKey?: () => boolean;
  runBackup: () => Promise<number>;
};

/** migrate-excel --target production: refuse before anything is written unless the backup can run and exits 0. */
export async function backupBeforeLoad(deps: BackupDeps): Promise<void> {
  if (!(deps.hasBackupKey ?? (() => keychainHas(KEYCHAIN.backupPublicKey)))()) {
    throw new Error("Refusing to load production without a backup first: Keychain has no gtm-backup-public-key. Run pnpm setup:keychain --backup-key (SETUP.md phase 4). Nothing was loaded.");
  }
  const code = await deps.runBackup();
  if (code !== 0) throw new Error(`Refusing to load production: the backup failed (exit ${code}). Nothing was loaded.`);
}
