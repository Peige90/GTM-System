// Logical backup of the gtm schema written by the app itself (user decision 27/12: no
// pg_dump on the Mac; backups made by a daily Vercel Cron into a private Blob store,
// encrypted — src/server/backup/envelope.ts). Storage- and crypto-agnostic: this module
// turns a database into a `Backup` value and back into bytes; it never decides where
// the bytes go.
//
// Type-exact form: every row is `row_to_json(t)::text`, produced by the server in a
// fixed session (TimeZone UTC, ISO dates, shortest-exact floats), so timestamps with
// time zone, numerics, jsonb, arrays and nulls keep their exact text; the restore
// parses the same text back with `json_populate_recordset` on the server
// (scripts/lib/backup-restore.ts). Rows are sorted by that text (COLLATE "C"), so a
// table's NDJSON and its sha256 are a function of the row SET: comparing two exports
// compares the tables row for row.
//
// One REPEATABLE READ READ ONLY transaction: every table and every count comes from
// the same snapshot. Data of live tokens and counters (sessions, verifications, rate
// limits, failure counters, trusted IPs) is never backed up (as before, plan M0.10):
// those tables are listed with 0 rows and restored empty.
import { createHash } from "node:crypto";
import { gunzipSync, gzipSync } from "node:zlib";
import type { PoolClient } from "pg";

export const BACKUP_FORMAT = "gtm-logical-backup/1";
export const EXCLUDED_DATA = ["auth_session", "auth_verification", "auth_rate_limit", "auth_failures", "auth_trusted_ips"] as const;
/** Drizzle's migration journal: backed up and compared (the restore recreates it by migrating), never loaded. */
export const MIGRATIONS_TABLE = "drizzle.__drizzle_migrations";
/** Upper bound of a decompressed backup (the real database is a few MB). */
export const MAX_BACKUP_BYTES = 512 * 1024 * 1024;
/** Upper bound of an encrypted backup file read from disk or from the Blob store (hostile input, G6 review S6). */
export const MAX_BACKUP_FILE_BYTES = 256 * 1024 * 1024;

/**
 * `sha256` covers the NDJSON (`row_to_json`) the backup carries; `recordSha256` covers each row's record text
 * (`t::text`) in the same order, which tells SQL NULL from JSON `null` in a jsonb column (row_to_json writes both as
 * null; G6 review C3). The restore re-exports every table and compares both before COMMIT.
 */
export type TableEntry = { table: string; rows: number; sha256: string; recordSha256: string; excluded: boolean };
export type Manifest = {
  format: typeof BACKUP_FORMAT;
  createdAt: string;
  source: { host: string | null; database: string; role: string; serverVersion: string };
  latestMigration: { hash: string; createdAt: number } | null;
  tables: TableEntry[];
};
/** `data[table]` = NDJSON of the table ("" for an excluded or empty table). */
export type Backup = { manifest: Manifest; data: Record<string, string> };

/** Session settings that fix the text form of every value (both for export and for verification). */
export const SESSION_SETTINGS = ["SET LOCAL TimeZone = 'UTC'", "SET LOCAL DateStyle = 'ISO, YMD'", "SET LOCAL IntervalStyle = 'postgres'", "SET LOCAL extra_float_digits = 1"];

const IDENT = /^[a-z_][a-z0-9_]*$/;
export const sha256 = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

export function quoteTable(qualified: string): string {
  const [schema, name, extra] = qualified.split(".");
  if (extra !== undefined || !schema || !name || !IDENT.test(schema) || !IDENT.test(name)) throw new Error(`invalid table name: ${qualified}`);
  return `"${schema}"."${name}"`;
}

type Q = Pick<PoolClient, "query">;

/** Every table of schema gtm, then the migration journal (when present), as `schema.name`. */
export async function listTables(client: Q): Promise<string[]> {
  const { rows } = await client.query<{ t: string }>(
    `SELECT 'gtm.' || tablename AS t FROM pg_catalog.pg_tables WHERE schemaname = 'gtm'
     UNION ALL SELECT 'drizzle.__drizzle_migrations' WHERE to_regclass('drizzle.__drizzle_migrations') IS NOT NULL
     ORDER BY 1`,
  );
  return rows.map((r) => r.t);
}

/** One table as sorted NDJSON plus the digest of its record texts (call inside a transaction that ran SESSION_SETTINGS). */
export async function exportTable(client: Q, qualified: string): Promise<{ text: string; rows: number; sha256: string; recordSha256: string }> {
  const { rows } = await client.query<{ j: string; r: string }>(
    `SELECT j, r FROM (SELECT row_to_json(t)::text AS j, t::text AS r FROM ${quoteTable(qualified)} t) s ORDER BY j COLLATE "C", r COLLATE "C"`,
  );
  const join = (xs: string[]) => (xs.length ? xs.join("\n") + "\n" : "");
  const text = join(rows.map((r) => r.j));
  return { text, rows: rows.length, sha256: sha256(text), recordSha256: sha256(join(rows.map((r) => r.r))) };
}

/**
 * JSON `null` stored in a jsonb column cannot survive the JSON round trip (it would come back as SQL NULL): the
 * backup refuses such a value by name instead of writing a file that cannot be restored exactly (G6 review C3).
 */
async function assertNoJsonNull(client: Q, qualified: string): Promise<void> {
  const [schema, name] = qualified.split(".");
  const { rows: cols } = await client.query<{ c: string }>(
    `SELECT a.attname AS c FROM pg_catalog.pg_attribute a JOIN pg_catalog.pg_class k ON k.oid = a.attrelid JOIN pg_catalog.pg_namespace n ON n.oid = k.relnamespace
      WHERE n.nspname = $1 AND k.relname = $2 AND a.attnum > 0 AND NOT a.attisdropped AND a.atttypid = 'jsonb'::regtype`,
    [schema, name],
  );
  for (const { c } of cols) {
    const col = `"${c.replace(/"/g, '""')}"`;
    const [n] = (await client.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${quoteTable(qualified)} WHERE ${col} = 'null'::jsonb`)).rows;
    if (n!.n > 0) throw new Error(`${qualified}.${c} holds ${n!.n} JSON null value(s), which a backup cannot restore exactly: store SQL NULL instead.`);
  }
}

const isExcluded = (qualified: string) => (EXCLUDED_DATA as readonly string[]).includes(qualified.replace(/^gtm\./, "")) && qualified.startsWith("gtm.");

/**
 * Reads the whole gtm schema in one snapshot. Returns null when the schema does not
 * exist yet (before the first migration). `host` goes into the manifest (no credentials).
 */
export async function backupDatabase(client: Q, opts: { now?: Date; host?: string | null } = {}): Promise<Backup | null> {
  await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
  try {
    for (const s of SESSION_SETTINGS) await client.query(s);
    const [meta] = (await client.query<{ gtm: boolean; role: string; db: string; v: string }>(
      "SELECT to_regnamespace('gtm') IS NOT NULL AS gtm, current_user AS role, current_database() AS db, current_setting('server_version') AS v",
    )).rows;
    if (!meta!.gtm) {
      await client.query("COMMIT");
      return null;
    }
    const tables: TableEntry[] = [];
    const data: Record<string, string> = {};
    for (const t of await listTables(client)) {
      if (isExcluded(t)) {
        tables.push({ table: t, rows: 0, sha256: sha256(""), recordSha256: sha256(""), excluded: true });
        data[t] = "";
        continue;
      }
      await assertNoJsonNull(client, t);
      const e = await exportTable(client, t);
      tables.push({ table: t, rows: e.rows, sha256: e.sha256, recordSha256: e.recordSha256, excluded: false });
      data[t] = e.text;
    }
    const mig = (await client.query<{ hash: string; created_at: string }>("SELECT hash, created_at::text FROM drizzle.__drizzle_migrations ORDER BY created_at DESC LIMIT 1")).rows[0];
    await client.query("COMMIT");
    return {
      manifest: {
        format: BACKUP_FORMAT,
        createdAt: (opts.now ?? new Date()).toISOString(),
        source: { host: opts.host ?? null, database: meta!.db, role: meta!.role, serverVersion: meta!.v },
        latestMigration: mig ? { hash: mig.hash, createdAt: Number(mig.created_at) } : null,
        tables,
      },
      data,
    };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  }
}

/** Problems that make a backup unusable (each names a table, never a value). Empty = the backup is whole. */
export function backupProblems(b: Backup): string[] {
  const problems: string[] = [];
  if (b?.manifest?.format !== BACKUP_FORMAT) return [`unknown format ${String(b?.manifest?.format)}`];
  const listed = new Set<string>();
  for (const e of b.manifest.tables) {
    if (listed.has(e.table)) problems.push(`${e.table}: listed twice`);
    listed.add(e.table);
    const text = b.data[e.table];
    if (typeof text !== "string") {
      problems.push(`${e.table}: data missing`);
      continue;
    }
    if (e.excluded && text !== "") problems.push(`${e.table}: excluded table carries data`);
    const lines = text === "" ? 0 : text.split("\n").length - 1;
    if (text !== "" && !text.endsWith("\n")) problems.push(`${e.table}: truncated`);
    if (lines !== e.rows) problems.push(`${e.table}: ${lines} rows, manifest says ${e.rows}`);
    if (sha256(text) !== e.sha256) problems.push(`${e.table}: sha256 differs from the manifest`);
    if (typeof e.recordSha256 !== "string" || !/^[0-9a-f]{64}$/.test(e.recordSha256)) problems.push(`${e.table}: record digest missing`);
  }
  for (const t of Object.keys(b.data)) if (!listed.has(t)) problems.push(`${t}: data not in the manifest`);
  if (!listed.has(MIGRATIONS_TABLE)) problems.push(`${MIGRATIONS_TABLE}: missing`);
  return problems;
}

export function serializeBackup(b: Backup): Uint8Array {
  return gzipSync(Buffer.from(JSON.stringify(b), "utf8"));
}

export function parseBackup(bytes: Uint8Array): Backup {
  if (bytes.byteLength > MAX_BACKUP_FILE_BYTES) throw new Error("The backup is larger than 256 MB: refusing it.");
  let json: string;
  try {
    json = gunzipSync(bytes, { maxOutputLength: MAX_BACKUP_BYTES }).toString("utf8");
  } catch {
    throw new Error("The backup is not a readable gzip stream.");
  }
  try {
    return JSON.parse(json) as Backup;
  } catch {
    throw new Error("The backup is not valid JSON.");
  }
}
