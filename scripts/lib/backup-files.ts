// Backup files on the Mac (user decision 27/12): encrypted .gtmbak files in ~/GTM-backups
// (mode 700, files 600, never overwritten), only with FileVault on. The daily backups
// live in the private Blob store; this folder holds the pre-change backups of
// db:migrate:prod / migrate-excel (pnpm backup:now) and the files pnpm backup:pull fetched.
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { decryptBackup } from "../../src/server/backup/envelope";
import { type Backup, backupProblems, parseBackup } from "../../src/server/backup/logical";

export const BACKUP_DIR = path.join(process.env.HOME ?? "", "GTM-backups");

export function fileVaultOn(): boolean {
  if (process.platform !== "darwin") return false;
  try {
    execFileSync("/usr/bin/fdesetup", ["isactive"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

export function assertFileVault(): void {
  if (!fileVaultOn()) throw new Error("FileVault is off. Turn it on before keeping customer data on this Mac (plan U2).");
}

/** Writes `name` (a plain file name) into `dir` with mode 600; refuses to overwrite. Returns the path. */
export function writeBackupFile(name: string, bytes: Uint8Array, dir: string = BACKUP_DIR): string {
  if (!/^gtm-[0-9A-Za-z-]+\.gtmbak$/.test(name)) throw new Error("invalid backup file name");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  const file = path.join(dir, name);
  writeFileSync(file, bytes, { mode: 0o600, flag: "wx" });
  chmodSync(file, 0o600);
  return file;
}

/** Decrypts (private key) and checks a backup file; throws with every problem named. */
export function openBackupFile(file: string, privateKey: string): Backup {
  const backup = parseBackup(decryptBackup(readFileSync(file), privateKey).plain);
  const problems = backupProblems(backup);
  if (problems.length) throw new Error(`The backup is not whole: ${problems.slice(0, 8).join("; ")}`);
  return backup;
}

/** Counts only: tables, rows, time, migration. */
export function describeBackup(b: Backup): string {
  const rows = b.manifest.tables.reduce((n, t) => n + t.rows, 0);
  const pick = (t: string) => b.manifest.tables.find((x) => x.table === `gtm.${t}`)?.rows ?? 0;
  return `taken ${b.manifest.createdAt} as ${b.manifest.source.role}, migration ${b.manifest.latestMigration?.createdAt ?? "-"}: ${b.manifest.tables.length} tables, ${rows} rows (accounts ${pick("accounts")}, prospects ${pick("prospects")}, deals ${pick("deals")}, users ${pick("auth_user")})`;
}
