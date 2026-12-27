// The daily backup (user decision 27/12): run by the daily Vercel Cron (one cron entry, the
// cleanup and the backup in the same route, each with its own result). Connects with the
// read-only gtm_backup role only (GTM_BACKUP_DATABASE_URL, direct host, TLS + channel
// binding through pool-config) and refuses any other role; encrypts with
// GTM_BACKUP_PUBLIC_KEY; writes one file per UTC day to the private Blob store (never
// overwriting), then applies the retention plan to backup names only.
import { Pool } from "pg";
import { buildPoolConfig } from "../db/pool-config";
import { encryptBackup } from "./envelope";
import { backupDatabase, serializeBackup } from "./logical";
import { BACKUP_PREFIX, type BackupStore, backupPathname, retentionPlan } from "./store";

export type DailyBackupResult =
  | { status: "written"; pathname: string; bytes: number; tables: number; rows: number; deleted: number }
  | { status: "exists"; pathname: string; deleted: number }
  | { status: "no_schema" }
  | { status: "not_configured" };

export type DailyBackupDeps = {
  connectionString: string | undefined;
  publicKey: string | undefined;
  store: BackupStore;
  vercelEnv: string | undefined;
  now?: Date;
};

export const BACKUP_ROLE = "gtm_backup";

export async function runDailyBackup(deps: DailyBackupDeps): Promise<DailyBackupResult> {
  if (!deps.connectionString || !deps.publicKey) {
    // Outside production an unconfigured backup is normal (local, e2e); in production it is an error.
    if (deps.vercelEnv !== "production") return { status: "not_configured" };
    throw new Error("Backup is not configured: GTM_BACKUP_DATABASE_URL and GTM_BACKUP_PUBLIC_KEY are required in production.");
  }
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
        const plan = retentionPlan(names);
        await deps.store.del(plan.delete);
        return plan.delete.length;
      };
      if (existing.some((b) => b.pathname === pathname)) return { status: "exists", pathname, deleted: await retention(existing.map((b) => b.pathname)) };
      const backup = await backupDatabase(client, { now, host: new URL(deps.connectionString).hostname });
      if (!backup) return { status: "no_schema" };
      const bytes = encryptBackup(serializeBackup(backup), deps.publicKey, now);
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
