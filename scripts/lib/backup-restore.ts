// Restore of an app-written backup (src/server/backup/logical.ts) into an EMPTY database
// (user decision 27/12; PLAN M0.10 "Dựng lại database", docs/operations.md §1.4).
//   1. the backup is whole: every table's row count and sha256 match its manifest;
//   2. the target is empty: no schema gtm (it is then migrated here), or a freshly
//      migrated one with no row in any gtm table except the app_meta row;
//   3. the target's migrations equal the backup's: same latest migration, same table
//      set, same migration journal (sha256) — otherwise check out the backup's commit;
//   4. ONE transaction: app_meta row replaced, every table loaded in foreign-key order by
//      `json_populate_recordset` on the server (the exact text the backup holds), nothing
//      disabled (no trigger or constraint is switched off; the audit tables only lose
//      UPDATE/DELETE for gtm_app, inserts by the owner are fine), then every table is
//      exported again inside the transaction and must equal the manifest (rows + sha256)
//      before COMMIT — a lossy type round trip or a missing row rolls everything back;
//   5. the caller runs check-invariants (scripts/lib/invariants.ts) afterwards.
import type { Pool } from "pg";
import { type Backup, MIGRATIONS_TABLE, SESSION_SETTINGS, backupProblems, exportTable, listTables, quoteTable } from "../../src/server/backup/logical";
import { BUSINESS_TABLES } from "../../src/server/db/table-groups";
import { type Environment, runMigrations } from "./migrate";
import { businessRestorePlan } from "./restore-sql";

export class RestoreRefused extends Error {}

export type RestoreReport = { tables: number; rows: number; loaded: string[]; dataVersion: number };

/** Tables of gtm in an order where every referenced table comes first (self-references allowed). */
export async function fkOrder(pool: Pool, tables: string[]): Promise<string[]> {
  const { rows } = await pool.query<{ child: string; parent: string }>(
    `SELECT 'gtm.' || c.relname AS child, 'gtm.' || p.relname AS parent
       FROM pg_catalog.pg_constraint k
       JOIN pg_catalog.pg_class c ON c.oid = k.conrelid JOIN pg_catalog.pg_class p ON p.oid = k.confrelid
      WHERE k.contype = 'f' AND k.connamespace = 'gtm'::regnamespace AND c.oid <> p.oid`,
  );
  const deps = new Map(tables.map((t) => [t, new Set<string>()]));
  for (const r of rows) deps.get(r.child)?.add(r.parent);
  const out: string[] = [];
  const state = new Map<string, "visiting" | "done">();
  const visit = (t: string) => {
    if (state.get(t) === "done") return;
    if (state.get(t) === "visiting") throw new Error(`foreign keys form a cycle at ${t}`);
    state.set(t, "visiting");
    for (const p of deps.get(t) ?? []) if (deps.has(p)) visit(p);
    state.set(t, "done");
    out.push(t);
  };
  for (const t of [...tables].sort()) visit(t);
  return out;
}

async function assertEmpty(pool: Pool): Promise<"fresh" | "migrated"> {
  const [s] = (await pool.query<{ gtm: boolean }>("SELECT to_regnamespace('gtm') IS NOT NULL AS gtm")).rows;
  if (!s!.gtm) return "fresh";
  const busy: string[] = [];
  for (const t of await listTables(pool)) {
    if (t === MIGRATIONS_TABLE) continue;
    const n = Number((await pool.query<{ n: string }>(`SELECT count(*)::text AS n FROM ${quoteTable(t)}`)).rows[0]!.n);
    if (n > (t === "gtm.app_meta" ? 1 : 0)) busy.push(`${t} (${n})`);
  }
  if (busy.length) throw new RestoreRefused(`The target database is not empty: ${busy.slice(0, 5).join(", ")}${busy.length > 5 ? ", …" : ""}. Restore only into an empty database.`);
  return "migrated";
}

/**
 * Restores `backup` into the empty database behind `pool` (owner role). `environment` labels a fresh database.
 * `businessOnly` (docs/operations.md §1.1–1.3): the database keeps running data in its access tables (users,
 * sessions, audit); only the business tables (src/server/db/table-groups.ts) are emptied — one explicit,
 * CASCADE-free TRUNCATE … RESTRICT — and loaded from the backup, and data_version becomes
 * max(current, backup's) + 1 so no earlier preview or D13 step 2 matches. Pause the project first.
 */
export async function restoreBackup(pool: Pool, backup: Backup, opts: { environment: Environment; businessOnly?: boolean }): Promise<RestoreReport> {
  const problems = backupProblems(backup);
  if (problems.length) throw new RestoreRefused(`The backup is not whole: ${problems.slice(0, 8).join("; ")}`);
  const m = backup.manifest;

  if (opts.businessOnly) {
    const [s] = (await pool.query<{ gtm: boolean }>("SELECT to_regnamespace('gtm') IS NOT NULL AS gtm")).rows;
    if (!s!.gtm) throw new RestoreRefused("A business-only restore needs the running database (schema gtm exists).");
  } else if ((await assertEmpty(pool)) === "fresh") await runMigrations(pool, opts.environment);
  const [mig] = (await pool.query<{ hash: string; created_at: string }>("SELECT hash, created_at::text FROM drizzle.__drizzle_migrations ORDER BY created_at DESC LIMIT 1")).rows;
  if (!m.latestMigration || !mig || Number(mig.created_at) !== m.latestMigration.createdAt || mig.hash !== m.latestMigration.hash) {
    throw new RestoreRefused(`The backup was taken at migration ${m.latestMigration?.createdAt ?? "(none)"}, this checkout migrates to ${mig?.created_at ?? "(none)"}. Check out the commit of that migration and run again.`);
  }
  // The JSON load cannot fill sequences, identity or generated columns: refuse a schema that has any (G6 review C5).
  const [special] = (await pool.query<{ seqs: string[]; cols: string[] }>(
    `SELECT ARRAY(SELECT c.relname::text FROM pg_catalog.pg_class c WHERE c.relnamespace = 'gtm'::regnamespace AND c.relkind = 'S' ORDER BY 1) AS seqs,
            ARRAY(SELECT c.relname || '.' || a.attname FROM pg_catalog.pg_attribute a JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
                   WHERE c.relnamespace = 'gtm'::regnamespace AND a.attnum > 0 AND NOT a.attisdropped AND (a.attidentity <> '' OR a.attgenerated <> '') ORDER BY 1) AS cols`,
  )).rows;
  if (special!.seqs.length || special!.cols.length) {
    throw new RestoreRefused(`The schema has a sequence, identity or generated column the restore cannot fill (${[...special!.seqs, ...special!.cols].join(", ")}): extend scripts/lib/backup-restore.ts first.`);
  }
  const target = await listTables(pool);
  const listed = m.tables.map((t) => t.table);
  const notCovered = target.filter((t) => !listed.includes(t));
  const unknown = listed.filter((t) => !target.includes(t));
  if (notCovered.length || unknown.length) {
    throw new RestoreRefused(`The backup's tables differ from the schema: ${[...notCovered.map((t) => `${t} not in the backup`), ...unknown.map((t) => `${t} not in the schema`)].join("; ")}.`);
  }
  const business = new Set(BUSINESS_TABLES.map((t) => `gtm.${t}`));
  const scope = opts.businessOnly ? target.filter((t) => business.has(t)) : target;
  const order = await fkOrder(pool, scope.filter((t) => t.startsWith("gtm.")));
  const entry = new Map(m.tables.map((t) => [t.table, t]));

  const client = await pool.connect();
  const loaded: string[] = [];
  let dataVersion: number;
  let targetEnvironment: string = opts.environment;
  try {
    await client.query("BEGIN");
    for (const s of SESSION_SETTINGS) await client.query(s);
    await client.query("SET CONSTRAINTS ALL DEFERRED");
    const journal = await exportTable(client, MIGRATIONS_TABLE);
    if (journal.sha256 !== entry.get(MIGRATIONS_TABLE)!.sha256) throw new RestoreRefused("The migration journal differs from the backup's: check out the backup's commit.");
    if (opts.businessOnly) {
      const current = Number((await client.query<{ v: string }>("SELECT data_version::text AS v FROM gtm.app_meta WHERE id = 1 FOR UPDATE")).rows[0]!.v);
      const fromBackup = Number((JSON.parse(backup.data["gtm.app_meta"]!.split("\n")[0]!) as { data_version: number | string }).data_version);
      await client.query(businessRestorePlan().truncate);
      dataVersion = Math.max(current, fromBackup) + 1;
      await client.query("UPDATE gtm.app_meta SET data_version = $1 WHERE id = 1", [dataVersion]);
    } else {
      targetEnvironment = (await client.query<{ e: string | null }>("SELECT environment AS e FROM gtm.app_meta WHERE id = 1")).rows[0]?.e ?? opts.environment;
      await client.query("DELETE FROM gtm.app_meta");
    }
    for (const t of order) {
      const e = entry.get(t)!;
      if (e.excluded || e.rows === 0) continue;
      const json = `[${backup.data[t]!.trimEnd().split("\n").join(",")}]`;
      const q = quoteTable(t);
      const res = await client.query(`INSERT INTO ${q} SELECT * FROM json_populate_recordset(NULL::${q}, $1::json)`, [json]);
      if (res.rowCount !== e.rows) throw new Error(`${t}: inserted ${res.rowCount} of ${e.rows} rows`);
      loaded.push(t);
    }
    // app_meta: the TARGET keeps its own environment label (G6 review C4); every other column must match.
    const withoutEnv = (text: string) => text.trimEnd().split("\n").filter(Boolean).map((l) => {
      const o = JSON.parse(l) as Record<string, unknown>;
      delete o.environment;
      return JSON.stringify(o);
    });
    const mismatch: string[] = [];
    for (const t of opts.businessOnly ? scope : target) {
      const e = entry.get(t)!;
      const now = await exportTable(client, t);
      if (t === "gtm.app_meta") {
        if (JSON.stringify(withoutEnv(now.text)) !== JSON.stringify(withoutEnv(backup.data[t]!))) mismatch.push(`${t}: content differs`);
        continue;
      }
      if (now.rows !== e.rows || now.sha256 !== e.sha256 || now.recordSha256 !== e.recordSha256) mismatch.push(`${t}: ${now.rows} rows${now.sha256 !== e.sha256 || now.recordSha256 !== e.recordSha256 ? ", content differs" : ""}`);
    }
    if (mismatch.length) throw new Error(`Restored tables differ from the backup, nothing kept: ${mismatch.join("; ")}`);
    if (!opts.businessOnly) await client.query("UPDATE gtm.app_meta SET environment = $1 WHERE id = 1", [targetEnvironment]);
    if (!opts.businessOnly) dataVersion = Number((await client.query<{ v: string }>("SELECT data_version::text AS v FROM gtm.app_meta WHERE id = 1")).rows[0]!.v);
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
  return { tables: scope.length, rows: m.tables.filter((t) => scope.includes(t.table)).reduce((n, t) => n + t.rows, 0), loaded, dataVersion: dataVersion! };
}

