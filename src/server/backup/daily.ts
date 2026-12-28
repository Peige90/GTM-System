// The daily backup (user decision 27/12): run by the daily Vercel Cron (one cron entry, the
// cleanup and the backup in the same route, each with its own result). Connects with the
// read-only gtm_backup role only (GTM_BACKUP_DATABASE_URL, direct host, TLS + channel
// binding through pool-config) and refuses any other role; encrypts with
// GTM_BACKUP_PUBLIC_KEY; writes one file per UTC day to the private Blob store (never
// overwriting), then applies the retention plan to backup names only. Every file is signed
// with GTM_BACKUP_SIGNING_KEY (Ed25519, Production only); the public key must have the id pinned
// in src/server/backup/trust.ts, or nothing is written (G6 security S1, S3).
import { Pool } from "pg";
import { buildPoolConfig } from "../db/pool-config";
import { type TrustedSigner, encryptBackup, keyIdOfPublicKey, readEnvelopeHeader, verifyEnvelope } from "./envelope";
import { backupDatabase, serializeBackup } from "./logical";
import { BACKUP_NAME_RE, BACKUP_PREFIX, type BackupStore, backupPathname, retentionPlan } from "./store";
import { BACKUP_ENCRYPTION_KEY_ID, BACKUP_SIGNERS } from "./trust";

export type DailyBackupResult =
  | { status: "written"; pathname: string; bytes: number; tables: number; rows: number; deleted: number }
  | { status: "exists"; pathname: string; deleted: number }
  | { status: "no_schema" }
  | { status: "not_configured" };

export type DailyBackupDeps = {
  connectionString: string | undefined;
  publicKey: string | undefined;
  /** GTM_BACKUP_SIGNING_KEY (base64 PKCS#8 Ed25519). */
  signingKey: string | undefined;
  /** Pinned key id (default src/server/backup/trust.ts); tests inject their own. */
  pinnedKeyId?: string | null;
  /** Pinned signers (default src/server/backup/trust.ts); tests inject their own. */
  pinnedSigners?: readonly TrustedSigner[];
  store: BackupStore;
  vercelEnv: string | undefined;
  now?: Date;
};

export const BACKUP_ROLE = "gtm_backup";

/**
 * Today's file was already in the store (an earlier run, or someone with access to the store planted it): it must be a
 * genuine backup for that day before the cron calls it done — a pinned signature, encrypted to the pinned key, signed on
 * the day its name says (the same checks restore and backup:status make). Otherwise the run fails loudly, and nothing
 * is deleted.
 */
async function assertGenuine(store: BackupStore, pathname: string, signers: readonly TrustedSigner[], keyId: string): Promise<void> {
  const bytes = await store.get(pathname);
  const refuse = (why: string) => new Error(`Today's backup ${pathname} is in the store but ${why}: not trusting it. Inspect the store (docs/operations.md §1.5).`);
  if (!bytes) throw refuse("could not be read");
  let header: ReturnType<typeof readEnvelopeHeader>;
  try {
    verifyEnvelope(bytes, signers);
    header = readEnvelopeHeader(bytes);
  } catch (err) {
    throw refuse(`does not verify (${err instanceof Error ? err.message : "unknown"})`);
  }
  if (header.keyId !== keyId) throw refuse("is encrypted to another key than the pinned one");
  const signedDay = new Date(header.createdAt).toISOString().slice(0, 10);
  if (signedDay !== BACKUP_NAME_RE.exec(pathname)?.[1]) throw refuse(`was signed on ${signedDay} (rollback)`);
}

export async function runDailyBackup(deps: DailyBackupDeps): Promise<DailyBackupResult> {
  if (!deps.connectionString || !deps.publicKey || !deps.signingKey) {
    // Outside production an unconfigured backup is normal (local, e2e); in production it is an error.
    if (deps.vercelEnv !== "production") return { status: "not_configured" };
    throw new Error("Backup is not configured: GTM_BACKUP_DATABASE_URL, GTM_BACKUP_PUBLIC_KEY and GTM_BACKUP_SIGNING_KEY are required in production.");
  }
  const pinned = deps.pinnedKeyId === undefined ? BACKUP_ENCRYPTION_KEY_ID : deps.pinnedKeyId;
  if (!pinned) throw new Error("No backup encryption key id is pinned in src/server/backup/trust.ts (pnpm setup:keychain --backup-key).");
  if (keyIdOfPublicKey(deps.publicKey) !== pinned) throw new Error("GTM_BACKUP_PUBLIC_KEY is not the pinned backup key: refusing to encrypt to it.");
  const now = deps.now ?? new Date();
  const pool = new Pool(buildPoolConfig(deps.connectionString, { vercelEnv: deps.vercelEnv, max: 1 }));
  try {
    const client = await pool.connect();
    try {
      const [who] = (await client.query<{ role: string; superuser: boolean; owns: boolean }>(
        `SELECT current_user AS role, r.rolsuper AS superuser,
                EXISTS (SELECT 1 FROM pg_catalog.pg_namespace n WHERE n.nspname = 'gtm' AND n.nspowner = r.oid) AS owns
           FROM pg_catalog.pg_roles r WHERE r.rolname = current_user`,
      )).rows;
      if (who!.role !== BACKUP_ROLE || who!.superuser || who!.owns) throw new Error("The backup must connect as the read-only gtm_backup role.");
      const pathname = backupPathname(now);
      const existing = await deps.store.list(BACKUP_PREFIX);
      const retention = async (names: string[]) => {
        const plan = retentionPlan(names, now);
        await deps.store.del(plan.delete);
        return plan.delete.length;
      };
      if (existing.some((b) => b.pathname === pathname)) {
        // Only the cron writes the store: a genuine Mac-signed file (another host's backup) must not hold the day.
        await assertGenuine(deps.store, pathname, (deps.pinnedSigners ?? BACKUP_SIGNERS).filter((s) => s.name === "cron"), pinned);
        return { status: "exists", pathname, deleted: await retention(existing.map((b) => b.pathname)) };
      }
      const backup = await backupDatabase(client, { now, host: new URL(deps.connectionString).hostname });
      if (!backup) return { status: "no_schema" };
      const bytes = encryptBackup(serializeBackup(backup), { publicKey: deps.publicKey, signingKey: deps.signingKey }, now);
      await deps.store.put(pathname, bytes);
      const deleted = await retention([...existing.map((b) => b.pathname), pathname]);
      return {
        status: "written",
        pathname,
        bytes: bytes.byteLength,
        tables: backup.manifest.tables.length,
        rows: backup.manifest.tables.reduce((n, t) => n + t.rows, 0),
        deleted,
      };
    } finally {
      client.release();
    }
  } finally {
    await pool.end();
  }
}
