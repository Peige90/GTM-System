// Backup files on the Mac (user decision 27/12): encrypted .gtmbak files in ~/GTM-backups
// (mode 700, files 600, never overwritten), only with FileVault on. The daily backups
// live in the private Blob store; this folder holds the pre-change backups of
// db:migrate:prod / migrate-excel (pnpm backup:now) and the files pnpm backup:pull fetched.
import { execFileSync } from "node:child_process";
import { chmodSync, closeSync, fstatSync, mkdirSync, openSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { type TrustedSigner, decryptBackup } from "../../src/server/backup/envelope";
import { type Backup, MAX_BACKUP_FILE_BYTES, backupProblems, parseBackup } from "../../src/server/backup/logical";
import { BACKUP_SIGNERS } from "../../src/server/backup/trust";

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

/** Reads a backup file with a size cap (hostile input, G6 review S6), from one handle. */
export function readBackupFile(file: string): Uint8Array {
  const fd = openSync(file, "r");
  try {
    if (fstatSync(fd).size > MAX_BACKUP_FILE_BYTES) throw new Error("The backup file is larger than 256 MB: refusing it.");
    return readFileSync(fd);
  } finally {
    closeSync(fd);
  }
}

/** Verifies the signature against the pinned signers, decrypts (private key) and checks a backup file; throws with every problem named. */
export function openBackupFile(file: string, privateKey: string, signers: readonly TrustedSigner[] = BACKUP_SIGNERS): Backup {
  const backup = parseBackup(decryptBackup(readBackupFile(file), privateKey, signers).plain);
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

/** Age in days of the newest .gtmbak in `dir` (null: none). For the doctor (G6 review S4). */
export function newestLocalBackupAgeDays(dir: string = BACKUP_DIR, now: Date = new Date()): number | null {
  let newest = 0;
  try {
    for (const f of readdirSync(dir)) if (f.endsWith(".gtmbak")) newest = Math.max(newest, statSync(path.join(dir, f)).mtimeMs);
  } catch {
    return null;
  }
  return newest ? (now.getTime() - newest) / 86_400_000 : null;
}
