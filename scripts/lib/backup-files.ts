// Backup files on the Mac (user decision 27/12): encrypted .gtmbak files in ~/GTM-backups
// (mode 700, files 600, never overwritten), only with FileVault on. The daily backups
// live in the private Blob store; this folder holds the pre-change backups of
// db:migrate:prod / migrate-excel (pnpm backup:now) and the files pnpm backup:pull fetched.
import { execFileSync } from "node:child_process";
import { chmodSync, closeSync, existsSync, fstatSync, mkdirSync, openSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { type TrustedSigner, decryptBackup, readEnvelopeHeader, verifyEnvelope } from "../../src/server/backup/envelope";
import { type Backup, MAX_BACKUP_FILE_BYTES, backupProblems, parseBackup } from "../../src/server/backup/logical";
import { BACKUP_NAME_RE, BACKUP_PREFIX, type BackupStore } from "../../src/server/backup/store";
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

export type SignerName = "cron" | "mac";

/** UTC date in a backup file name: daily `gtm-YYYY-MM-DD.gtmbak`, or backup:now `gtm-YYYY-MM-DDTHH-MM-SS-mmmZ[-branch].gtmbak`. */
export function nameDate(name: string): string | null {
  return /^gtm-(\d{4}-\d{2}-\d{2})(T[0-9A-Z-]+)?(-branch)?\.gtmbak$/.exec(path.basename(name))?.[1] ?? null;
}

/**
 * Signature (pinned signers, optionally only one of them), then the SIGNED time against the date in the name:
 * an old genuine backup uploaded again under a newer name would otherwise be taken as the newest (rollback /
 * replay, G6 re-review). Returns who signed and when.
 */
export function checkSignedName(name: string, bytes: Uint8Array, opts: { signers?: readonly TrustedSigner[]; signer?: SignerName } = {}): { signer: string; createdAt: string } {
  const pinned = opts.signers ?? BACKUP_SIGNERS;
  if (opts.signer && !pinned.some((s) => s.name === opts.signer)) throw new Error(`No pinned signer named ${opts.signer}.`);
  const signer = verifyEnvelope(bytes, pinned);
  if (opts.signer && signer !== opts.signer) throw new Error(`This backup was signed by ${signer}, not ${opts.signer}: refusing it (--signer ${opts.signer}).`);
  const { createdAt } = readEnvelopeHeader(bytes);
  const signedDate = new Date(createdAt).toISOString().slice(0, 10);
  const named = nameDate(name);
  if (named !== signedDate) throw new Error(`The file is named ${named ?? "without a date"} but was signed on ${signedDate}: an old backup under a new name (rollback). Refusing it.`);
  return { signer, createdAt };
}

/** Signature, signed date vs name, then decryption (private key) and the per-table checks; throws with every problem named. */
export function openBackupFile(file: string, privateKey: string, opts: { signers?: readonly TrustedSigner[]; signer?: SignerName } = {}): { backup: Backup; signer: string; createdAt: string } {
  const bytes = readBackupFile(file);
  const meta = checkSignedName(file, bytes, opts);
  const backup = parseBackup(decryptBackup(bytes, privateKey, opts.signers ?? BACKUP_SIGNERS).plain);
  const problems = backupProblems(backup);
  if (problems.length) throw new Error(`The backup is not whole: ${problems.slice(0, 8).join("; ")}`);
  return { backup, ...meta };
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

export type PullResult = { file: string; bytes: number; count: number; backup: Backup; signer: string; createdAt: string };

/**
 * pnpm backup:pull: the newest (or `date`'s) daily backup from the store into `dir`. The signature and the signed
 * date are checked BEFORE the file is kept (an old backup re-uploaded under a newer name is refused), then the file
 * on disk is opened whole: decrypted with `privateKey()` (read only now; macOS asks) and checked table by table.
 */
export async function pullBackup(
  store: Pick<BackupStore, "list" | "get">,
  opts: { date?: string; dir?: string; privateKey: () => string; signers?: readonly TrustedSigner[] },
): Promise<PullResult> {
  const dir = opts.dir ?? BACKUP_DIR;
  const names = (await store.list(BACKUP_PREFIX)).map((b) => b.pathname).filter((p) => BACKUP_NAME_RE.test(p)).sort();
  if (!names.length) throw new Error("No backup in the store yet.");
  const pick = opts.date ? names.find((p) => BACKUP_NAME_RE.exec(p)![1] === opts.date) : names.at(-1);
  if (!pick) throw new Error(`No backup for ${opts.date}. Newest: ${BACKUP_NAME_RE.exec(names.at(-1)!)![1]}.`);
  const bytes = await store.get(pick);
  if (!bytes) throw new Error("The backup could not be read from the store.");
  const name = path.basename(pick);
  checkSignedName(pick, bytes, { signers: opts.signers });
  const target = path.join(dir, name);
  const file = existsSync(target) && Buffer.compare(readFileSync(target), Buffer.from(bytes)) === 0 ? target : writeBackupFile(name, bytes, dir);
  const opened = openBackupFile(file, opts.privateKey(), { signers: opts.signers });
  return { file, bytes: bytes.byteLength, count: names.length, ...opened };
}
