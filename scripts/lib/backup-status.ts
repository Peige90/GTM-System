// Is the daily backup running? (G6 review S4/C1: nobody would notice a failing cron; Vercel keeps
// logs only briefly.) `pnpm backup:status` lists the private Blob store (names; through the app's
// POST /api/backup/access since 28/12) and checks the newest file's signature,
// FAILs when the newest gtm-YYYY-MM-DD file is older than 2 days, and records the result in
// ~/.config/gtm/backup-status.json (mode 600) for setup:doctor, which reads it without any secret.
import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { homedir } from "node:os";
import path from "node:path";
import type { TrustedSigner } from "../../src/server/backup/envelope";
import { BACKUP_NAME_RE, BACKUP_PREFIX, type BackupStore } from "../../src/server/backup/store";
import { checkSignedName } from "./backup-files";

export const MAX_BACKUP_AGE_DAYS = 2;
/** The doctor asks for a new `backup:status` when the last record is older than this. */
export const STATUS_RECORD_MAX_AGE_DAYS = 8;
export const LOCAL_COPY_MAX_AGE_DAYS = 7;

export type BackupStatus = {
  ok: boolean;
  count: number;
  newest: string | null;
  ageDays: number | null;
  checkedAt: string;
  /** Signed time and signer of the newest file (its signature and its signed date vs its name are checked). */
  newestSignedAt?: string | null;
  signer?: string | null;
  problem?: string;
};

const DAY = 86_400_000;

/** From the store's pathnames: count of backup files, newest date (UTC day, not after today), its age. */
export function backupStatus(pathnames: readonly string[], now: Date): BackupStatus {
  const today = now.toISOString().slice(0, 10);
  const dates = pathnames.flatMap((p) => BACKUP_NAME_RE.exec(p)?.[1] ?? []).filter((d) => d <= today).sort();
  const newest = dates.at(-1) ?? null;
  const ageDays = newest ? Math.floor((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${newest}T00:00:00Z`)) / DAY) : null;
  return { ok: ageDays !== null && ageDays <= MAX_BACKUP_AGE_DAYS, count: dates.length, newest, ageDays, checkedAt: now.toISOString() };
}

/** The newest file itself: pinned signature, and its signed date must equal the date in its name (rollback check). */
export function withNewestSignature(s: BackupStatus, newestPathname: string | null, bytes: Uint8Array | null, signers?: readonly TrustedSigner[]): BackupStatus {
  if (!newestPathname) return { ...s, newestSignedAt: null, signer: null };
  if (!bytes) return { ...s, ok: false, newestSignedAt: null, signer: null, problem: "the newest file could not be read" };
  try {
    const m = checkSignedName(newestPathname, bytes, { signers });
    return { ...s, newestSignedAt: m.createdAt, signer: m.signer };
  } catch (err) {
    return { ...s, ok: false, newestSignedAt: null, signer: null, problem: err instanceof Error ? err.message : "signature check failed" };
  }
}

/** The whole check against a store (the Mac: the remote store of scripts/lib/backup-remote.ts). */
export async function storeStatus(store: Pick<BackupStore, "list" | "get">, now: Date, signers?: readonly TrustedSigner[]): Promise<BackupStatus> {
  const names = (await store.list(BACKUP_PREFIX)).map((b) => b.pathname);
  const base = backupStatus(names, now);
  const newestPath = base.newest ? names.find((p) => BACKUP_NAME_RE.exec(p)?.[1] === base.newest) ?? null : null;
  return withNewestSignature(base, newestPath, newestPath ? await store.get(newestPath) : null, signers);
}

export function statusRecordPath(): string {
  return path.join(homedir(), ".config", "gtm", "backup-status.json");
}

export function writeStatusRecord(s: BackupStatus, file: string = statusRecordPath()): void {
  const dir = path.dirname(file);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = path.join(dir, `.backup-status-${randomBytes(6).toString("hex")}.tmp`);
  try {
    writeFileSync(tmp, JSON.stringify(s, null, 2) + "\n", { mode: 0o600, flag: "wx" });
    chmodSync(tmp, 0o600);
    renameSync(tmp, file);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw err;
  }
}

export function readStatusRecord(file: string = statusRecordPath()): BackupStatus | null {
  try {
    const v = JSON.parse(readFileSync(file, "utf8")) as BackupStatus;
    return typeof v.checkedAt === "string" && typeof v.count === "number" ? v : null;
  } catch {
    return null;
  }
}
