// P-6 catalog checks (plan §5 P-6, setup plan §3.3), read-only. Used by
// scripts/check-db.ts (production and CI) and by the integration tests.
// Results name objects and roles only; they never contain secrets.

import { APPEND_ONLY_TABLES } from "../db/grants";

/** Runs one read-only statement and returns its rows. */
export type Sql = <T = Record<string, unknown>>(text: string, params?: unknown[]) => Promise<T[]>;

export type CheckResult = { name: string; ok: boolean; detail?: string };


/** Natural keys that must stay UNIQUE DEFERRABLE INITIALLY DEFERRED (PLAN §3.3, drizzle/0005_deferrable_keys.sql). */
export const DEFERRABLE_KEYS = [
  { table: "accounts", constraint: "accounts_account_key_key", column: "account_key" },
  { table: "prospects", constraint: "prospects_prospect_key_key", column: "prospect_key" },
] as const;

/** Reads the deferrable unique keys from the catalog; every listed key must exist, be unique, deferrable and initially deferred. */
export async function deferrableKeyChecks(sql: Sql): Promise<CheckResult[]> {
  const rows = await sql<{ conname: string; contype: string; condeferrable: boolean; condeferred: boolean; cols: string[] }>(
    `SELECT c.conname, c.contype, c.condeferrable, c.condeferred,
            ARRAY(SELECT a.attname::text FROM unnest(c.conkey) k JOIN pg_catalog.pg_attribute a
                    ON a.attrelid = c.conrelid AND a.attnum = k) AS cols
       FROM pg_catalog.pg_constraint c
      WHERE c.connamespace = 'gtm'::regnamespace AND c.conname = ANY($1)`,
    [DEFERRABLE_KEYS.map((k) => k.constraint)],
  );
  return DEFERRABLE_KEYS.map((k) => {
    const r = rows.find((x) => x.conname === k.constraint);
    const bad: string[] = [];
    if (!r) bad.push("missing");
    else {
      if (r.contype !== "u") bad.push("not UNIQUE");
      if (!r.condeferrable) bad.push("not DEFERRABLE");
      if (!r.condeferred) bad.push("not INITIALLY DEFERRED");
      if (r.cols.join(",") !== k.column) bad.push(`columns ${r.cols.join(",")}`);
    }
    return check(`gtm.${k.table}.${k.column}: UNIQUE DEFERRABLE INITIALLY DEFERRED`, bad);
  });
}

export const APP_ROLES = ["gtm_app", "gtm_backup"] as const;
const FORBIDDEN_ROLES = ["authenticated", "anonymous"];
const BACKUP_WRITES = ["INSERT", "UPDATE", "DELETE", "TRUNCATE"] as const;

const list = (items: string[]) => (items.length ? items.join(", ") : undefined);
const check = (name: string, bad: string[], okDetail?: string): CheckResult =>
  bad.length ? { name, ok: false, detail: list(bad) } : { name, ok: true, ...(okDetail ? { detail: okDetail } : {}) };

/** (d) Neon Data API / Auth roles absent; (e) gtm_app and gtm_backup exist and carry no elevated attribute or ownership. */
export async function roleChecks(sql: Sql): Promise<CheckResult[]> {
  const results: CheckResult[] = [];
  const forbidden = await sql<{ rolname: string }>("SELECT rolname FROM pg_catalog.pg_roles WHERE rolname = ANY($1) ORDER BY 1", [
    FORBIDDEN_ROLES,
  ]);
  results.push(check("no authenticated/anonymous role (Neon Data API and Neon Auth off)", forbidden.map((r) => r.rolname)));

  const roles = await sql<{
    rolname: string;
    rolsuper: boolean;
    rolcreaterole: boolean;
    rolcreatedb: boolean;
    rolreplication: boolean;
    rolbypassrls: boolean;
    rolcanlogin: boolean;
    owns: number;
  }>(
    `SELECT r.rolname, r.rolsuper, r.rolcreaterole, r.rolcreatedb, r.rolreplication, r.rolbypassrls, r.rolcanlogin,
            (SELECT count(*) FROM pg_catalog.pg_class c WHERE c.relowner = r.oid)::int AS owns
       FROM pg_catalog.pg_roles r WHERE r.rolname = ANY($1)`,
    [[...APP_ROLES]],
  );
  const missing = APP_ROLES.filter((name) => !roles.some((r) => r.rolname === name));
  results.push(check("roles gtm_app and gtm_backup exist", missing.map((m) => `${m} missing (pnpm setup:roles)`)));

  const neonSu = (await sql<{ ok: boolean }>("SELECT to_regrole('neon_superuser') IS NOT NULL AS ok"))[0]!.ok;
  const gtmExists = (await sql<{ ok: boolean }>("SELECT to_regnamespace('gtm') IS NOT NULL AS ok"))[0]!.ok;
  for (const r of roles) {
    const bad: string[] = [];
    if (r.rolsuper) bad.push("SUPERUSER");
    if (r.rolcreaterole) bad.push("CREATEROLE");
    if (r.rolcreatedb) bad.push("CREATEDB");
    if (r.rolreplication) bad.push("REPLICATION");
    if (r.rolbypassrls) bad.push("BYPASSRLS");
    if (!r.rolcanlogin) bad.push("cannot LOGIN");
    if (r.owns > 0) bad.push(`owns ${r.owns} relation(s)`);
    if (neonSu) {
      const [m] = await sql<{ member: boolean }>("SELECT pg_has_role($1, 'neon_superuser', 'MEMBER') AS member", [r.rolname]);
      if (m!.member) bad.push("member of neon_superuser");
    }
    if (gtmExists) {
      const [c] = await sql<{ create: boolean }>("SELECT has_schema_privilege($1, 'gtm', 'CREATE') AS create", [r.rolname]);
      if (c!.create) bad.push("CREATE on schema gtm");
    }
    results.push(check(`${r.rolname}: no elevated attribute, membership, ownership or CREATE`, bad));
  }
  return results;
}

/** Full P-6 catalog: (a)–(g) of the setup plan §3.3, plus the role checks. */
export async function catalogChecks(
  sql: Sql,
  opts: { ownerRole: string; expectEnvironment?: string },
): Promise<CheckResult[]> {
  const results: CheckResult[] = [];
  const [schemas] = await sql<{ gtm: boolean; drizzle: boolean }>(
    "SELECT to_regnamespace('gtm') IS NOT NULL AS gtm, to_regnamespace('drizzle') IS NOT NULL AS drizzle",
  );
  if (!schemas!.gtm) {
    return [{ name: "schema gtm exists", ok: false, detail: "run the migrations first (pnpm db:migrate:prod)" }];
  }
  if (opts.expectEnvironment) {
    const rows = await sql<{ environment: string | null }>("SELECT environment FROM gtm.app_meta WHERE id = 1");
    const env = rows[0]?.environment ?? "(none)";
    results.push(check(`app_meta.environment = ${opts.expectEnvironment}`, env === opts.expectEnvironment ? [] : [`is ${env}`]));
  }

  const allowed = new Set([opts.ownerRole, ...APP_ROLES]);

  // (a) every table, view and sequence in gtm: only the owner, gtm_app and gtm_backup hold privileges.
  const relGrants = await sql<{ relname: string; grantee: string }>(
    `SELECT DISTINCT c.relname, CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE pg_catalog.pg_get_userbyid(a.grantee) END AS grantee
       FROM pg_catalog.pg_class c
       JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
       CROSS JOIN LATERAL aclexplode(coalesce(c.relacl,
         acldefault((CASE WHEN c.relkind = 'S' THEN 's' ELSE 'r' END)::"char", c.relowner))) a
      WHERE n.nspname = 'gtm' AND c.relkind IN ('r', 'p', 'S', 'v', 'm', 'f')
      ORDER BY 1, 2`,
  );
  results.push(
    check(
      "gtm tables and sequences: privileges only for owner, gtm_app, gtm_backup",
      relGrants.filter((g) => !allowed.has(g.grantee)).map((g) => `${g.grantee} on gtm.${g.relname}`),
    ),
  );

  // (b) PUBLIC (and any other role) has nothing on schema gtm; PUBLIC cannot execute gtm functions.
  const nspGrants = await sql<{ grantee: string; privilege_type: string }>(
    `SELECT CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE pg_catalog.pg_get_userbyid(a.grantee) END AS grantee, a.privilege_type
       FROM pg_catalog.pg_namespace n
       CROSS JOIN LATERAL aclexplode(coalesce(n.nspacl, acldefault('n'::"char", n.nspowner))) a
      WHERE n.nspname = 'gtm'`,
  );
  results.push(
    check(
      "schema gtm: no privilege for PUBLIC or other roles",
      nspGrants.filter((g) => !allowed.has(g.grantee)).map((g) => `${g.grantee} has ${g.privilege_type}`),
    ),
  );
  const publicFns = await sql<{ fn: string }>(
    `SELECT p.oid::regprocedure::text AS fn FROM pg_catalog.pg_proc p
      WHERE p.pronamespace = 'gtm'::regnamespace AND has_function_privilege('public', p.oid, 'EXECUTE') ORDER BY 1`,
  );
  results.push(check("gtm functions: PUBLIC cannot EXECUTE", publicFns.map((f) => f.fn)));

  // (c) no app table in public (objects that belong to an extension are not ours).
  const publicTables = await sql<{ relname: string }>(
    `SELECT c.relname FROM pg_catalog.pg_class c
      WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p')
        AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_depend d
                         WHERE d.classid = 'pg_catalog.pg_class'::regclass AND d.objid = c.oid AND d.deptype = 'e')
      ORDER BY 1`,
  );
  results.push(check("no table in schema public", publicTables.map((t) => `public.${t.relname}`)));

  // (d) leftovers of gate M0.11 (and the forbidden roles, in roleChecks).
  const gateSchemas = await sql<{ nspname: string }>(
    "SELECT nspname FROM pg_catalog.pg_namespace WHERE left(nspname, 8) = 'gtm_gate' ORDER BY 1",
  );
  results.push(check("no gate M0.11 schema left (gtm_gate*)", gateSchemas.map((s) => s.nspname)));

  // (e) role attributes, membership, ownership, CREATE on gtm.
  const roles = await roleChecks(sql);
  results.push(...roles);
  const existing = new Set(
    (await sql<{ rolname: string }>("SELECT rolname FROM pg_catalog.pg_roles WHERE rolname = ANY($1)", [[...APP_ROLES]])).map((r) => r.rolname),
  );

  // (f) gtm_backup: read-only, and reads every table of gtm and drizzle.
  if (existing.has("gtm_backup")) {
    if (!schemas!.drizzle) {
      results.push({ name: "gtm_backup reads every gtm and drizzle table", ok: false, detail: "schema drizzle missing" });
    } else {
      const rows = await sql<{ rel: string; sel: boolean; usage: boolean } & Record<string, boolean | string>>(
        `SELECT n.nspname || '.' || c.relname AS rel,
                has_schema_privilege('gtm_backup', n.oid, 'USAGE') AS usage,
                has_table_privilege('gtm_backup', c.oid, 'SELECT') AS sel,
                ${BACKUP_WRITES.map((p) => `has_table_privilege('gtm_backup', c.oid, '${p}') AS "${p}"`).join(", ")}
           FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname IN ('gtm', 'drizzle') AND c.relkind IN ('r', 'p') ORDER BY 1`,
      );
      results.push(
        check(
          "gtm_backup: no INSERT/UPDATE/DELETE/TRUNCATE",
          rows.flatMap((r) => BACKUP_WRITES.filter((p) => r[p] === true).map((p) => `${p} on ${r.rel}`)),
        ),
      );
      results.push(
        check(
          "gtm_backup reads every gtm and drizzle table",
          rows.filter((r) => !r.sel || !r.usage).map((r) => r.rel),
        ),
      );
    }
  }

  // (g) audit trails are append-only for the app (each table must exist).
  if (existing.has("gtm_app")) {
    for (const table of APPEND_ONLY_TABLES) {
      const [present] = await sql<{ ok: boolean }>("SELECT to_regclass($1) IS NOT NULL AS ok", [`gtm.${table}`]);
      if (!present!.ok) {
        results.push({ name: `gtm_app: no UPDATE/DELETE/TRUNCATE on gtm.${table}`, ok: false, detail: "table missing" });
        continue;
      }
      const audit = await sql<{ u: boolean; d: boolean; t: boolean }>(
        `SELECT has_table_privilege('gtm_app', $1, 'UPDATE') AS u,
                has_table_privilege('gtm_app', $1, 'DELETE') AS d,
                has_table_privilege('gtm_app', $1, 'TRUNCATE') AS t`,
        [`gtm.${table}`],
      );
      const a = audit[0]!;
      results.push(
        check(
          `gtm_app: no UPDATE/DELETE/TRUNCATE on gtm.${table}`,
          [a.u && "UPDATE", a.d && "DELETE", a.t && "TRUNCATE"].filter((x): x is string => !!x),
        ),
      );
    }
  }

  // (h) natural keys are deferrable unique constraints (applyChangeSet relies on it).
  results.push(...(await deferrableKeyChecks(sql)));
  return results;
}

export function failed(results: CheckResult[]): CheckResult[] {
  return results.filter((r) => !r.ok);
}

export function formatResults(results: CheckResult[]): string[] {
  return results.map((r) => `${r.ok ? "PASS" : "FAIL"}  ${r.name}${r.detail ? `: ${r.detail}` : ""}`);
}
