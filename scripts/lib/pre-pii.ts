// check:db --pre-pii (build plan §3.4 G-PII, gate G6): forensic, read-only
// comparison of the target database's catalog with a BASELINE taken from a
// database freshly migrated on this Mac (not a hand-written list). Every schema
// counts, `public` included. Anything the target has that the baseline does not
// (or the baseline has that the target lacks) fails, with object names only —
// catalog identifiers and md5 digests of definitions, never row data.
//
// Objects created by Postgres itself (oid < 16384, FirstNormalObjectId) and the
// members of extensions are left out on both sides; extensions are listed by
// name. The target's owner role (current_user: neondb_owner in production,
// gtm_owner on the baseline) is written `<owner>` and the current database
// `<db>`, so the two sides compare. Cluster-wide objects that differ by nature
// between a Mac cluster and Neon are graded against explicit allowlists:
// NEON_SYSTEM_ROLES (roles Neon creates itself) and the database allowlist
// (the app database + postgres, template0, template1). Both are fail-closed: an
// unknown name FAILS and is reported, so a Neon object not listed here stops the
// gate until someone looks at it.
// Out of sight of any catalog query: Neon-level objects (branches, API keys, compute endpoints,
// project members, IP allow rules). The G-PII decision records that they must be checked in the
// Neon console (scripts/lib/decisions.ts NEON_CONSOLE_CHECK, SETUP "Còn lại cho G7").
import type { CheckResult, Sql } from "./db-checks";

/**
 * Roles Neon creates in every project (not by the user): the platform's own
 * superuser and the group the owner role belongs to. Guess from Neon's docs
 * (G6, no production call made): confirm at the first G7b run; any other role
 * fails the check by name.
 */
export const NEON_SYSTEM_ROLES = ["cloud_admin", "neon_superuser"] as const;

/**
 * Other objects Neon itself keeps in a project, accepted only as EXACT fingerprint lines (a changed
 * attribute, another membership or a logical slot still fails). Found at the first production
 * pre-pii run (29/12/2026) and matched against Neon's own material:
 * - `neon_service`: Neon's internal service role (LOGIN, hidden from the console/API role lists),
 *   member of `neon_superuser` (neondatabase/website PRs #5846, #7817).
 * - `neon_extension_manager`, `token_roles`: names Neon reserves (docs "Manage roles", reserved
 *   role names; PR #7140; neondatabase/neon issue #12974 for token_roles).
 * - `wal_proposer_slot`, `wal_retention_slot`: Neon's internal PHYSICAL slots (safekeeper WAL),
 *   not logical replication (neondatabase/website PR #7106).
 * Not required: a project without one of them passes. Applied to production only (check-db.ts).
 */
export const NEON_PLATFORM_OBJECTS: Partial<Record<Category, readonly string[]>> = {
  roles: ["neon_extension_manager []", "neon_service [CREATEROLE CREATEDB LOGIN REPLICATION BYPASSRLS]", "token_roles []"],
  memberships: ["neon_service in neon_superuser"],
  "replication slots": ["wal_proposer_slot physical", "wal_retention_slot physical"],
};

/** Databases allowed besides the app database (build plan §3.4). */
export const SYSTEM_DATABASES = ["postgres", "template0", "template1"] as const;

export type Fingerprint = Record<Category, string[]>;

export const CATEGORIES = [
  "roles",
  "memberships",
  "role settings",
  "extensions",
  "event triggers",
  "schemas",
  "relations",
  "columns",
  "constraints",
  "indexes",
  "types",
  "view definitions",
  "functions",
  "triggers",
  "rules",
  "row security",
  "grants",
  "default privileges",
  "publications",
  "subscriptions",
  "foreign data",
  "large objects",
  "replication slots",
] as const;
export type Category = (typeof CATEGORIES)[number];

type Ctx = { owner: string; db: string; ignoreRoles: Set<string> };

/** `<owner>` for the owner role, `<db>` for the current database; other names unchanged. */
const role = (ctx: Ctx, name: string) => (name === ctx.owner ? "<owner>" : name);

/** aclitem[] text → sorted `grantee=privs/grantor` with normalised names; entries for ignored roles dropped. */
export function normalizeAcl(acl: string | null, ctx: Ctx): string {
  if (!acl) return "-";
  const items = acl.replace(/^\{|\}$/g, "").split(",").filter(Boolean);
  const out: string[] = [];
  for (const raw of items) {
    const item = raw.replace(/^"|"$/g, "");
    const m = /^(.*)=([^/]*)\/(.*)$/.exec(item);
    if (!m) {
      out.push(item);
      continue;
    }
    const grantee = m[1] === "" ? "PUBLIC" : m[1]!;
    if (ctx.ignoreRoles.has(grantee)) continue;
    out.push(`${grantee === "PUBLIC" ? "PUBLIC" : role(ctx, grantee)}=${m[2]}/${role(ctx, m[3]!)}`);
  }
  return out.sort().join(",") || "-";
}

const USER_OBJECT = 16384;
/** Not a member of an extension (pg_depend deptype 'e'). */
const notExtension = (cls: string, oid: string) =>
  `NOT EXISTS (SELECT 1 FROM pg_catalog.pg_depend d WHERE d.classid = '${cls}'::regclass AND d.objid = ${oid} AND d.deptype = 'e')`;
const userSchemaFilter = `n.nspname NOT IN ('pg_catalog', 'information_schema', 'pg_toast') AND n.nspname NOT LIKE 'pg_temp_%' AND n.nspname NOT LIKE 'pg_toast_temp_%'`;

/** Reads the catalog of the connected database (read-only statements). */
export async function fingerprint(sql: Sql, opts: { ignoreRoles?: readonly string[] } = {}): Promise<Fingerprint> {
  const [who] = await sql<{ owner: string; db: string }>("SELECT current_user AS owner, current_database() AS db");
  const ctx: Ctx = { owner: who!.owner, db: who!.db, ignoreRoles: new Set(opts.ignoreRoles ?? []) };
  const skipRole = (name: string) => name === ctx.owner || ctx.ignoreRoles.has(name);
  const fp = Object.fromEntries(CATEGORIES.map((c) => [c, [] as string[]])) as Fingerprint;

  const roles = await sql<{ rolname: string; attrs: string }>(
    `SELECT rolname, concat_ws(' ', CASE WHEN rolsuper THEN 'SUPERUSER' END, CASE WHEN rolcreaterole THEN 'CREATEROLE' END,
            CASE WHEN rolcreatedb THEN 'CREATEDB' END, CASE WHEN rolcanlogin THEN 'LOGIN' END, CASE WHEN rolreplication THEN 'REPLICATION' END,
            CASE WHEN rolbypassrls THEN 'BYPASSRLS' END, CASE WHEN NOT rolinherit THEN 'NOINHERIT' END,
            CASE WHEN rolconnlimit <> -1 THEN 'CONNECTION LIMIT ' || rolconnlimit END,
            CASE WHEN rolvaliduntil IS NOT NULL THEN 'VALID UNTIL ' || to_char(rolvaliduntil AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') END) AS attrs
       FROM pg_catalog.pg_roles WHERE oid >= ${USER_OBJECT}`,
  );
  fp.roles = roles.filter((r) => !skipRole(r.rolname)).map((r) => `${r.rolname} [${r.attrs}]`);

  const members = await sql<{ grp: string; member: string; admin: boolean }>(
    `SELECT g.rolname AS grp, m.rolname AS member, a.admin_option AS admin
       FROM pg_catalog.pg_auth_members a
       JOIN pg_catalog.pg_roles g ON g.oid = a.roleid JOIN pg_catalog.pg_roles m ON m.oid = a.member
      WHERE g.oid >= ${USER_OBJECT} OR m.oid >= ${USER_OBJECT}`,
  );
  fp.memberships = members.filter((r) => !skipRole(r.member)).map((r) => `${role(ctx, r.member)} in ${role(ctx, r.grp)}${r.admin ? " WITH ADMIN" : ""}`);

  const settings = await sql<{ rolname: string | null; datname: string | null; setconfig: string[] }>(
    `SELECT r.rolname, d.datname, s.setconfig FROM pg_catalog.pg_db_role_setting s
       LEFT JOIN pg_catalog.pg_roles r ON r.oid = s.setrole LEFT JOIN pg_catalog.pg_database d ON d.oid = s.setdatabase`,
  );
  fp["role settings"] = settings
    .filter((s) => (s.rolname === null || !skipRole(s.rolname)) && (s.datname === null || s.datname === ctx.db))
    .map((s) => `${s.rolname ?? "*"}@${s.datname === null ? "*" : "<db>"}: ${[...s.setconfig].sort().join("; ")}`);

  fp.extensions = (await sql<{ extname: string; extversion: string; nsp: string }>(
    "SELECT e.extname, e.extversion, n.nspname AS nsp FROM pg_catalog.pg_extension e JOIN pg_catalog.pg_namespace n ON n.oid = e.extnamespace",
  )).map((e) => `${e.extname} ${e.extversion} in ${e.nsp}`);

  fp["event triggers"] = (await sql<{ evtname: string; evtevent: string; evtenabled: string }>(
    "SELECT evtname, evtevent, evtenabled FROM pg_catalog.pg_event_trigger",
  )).map((e) => `${e.evtname} on ${e.evtevent} (${e.evtenabled})`);

  fp.schemas = (await sql<{ nspname: string; owner: string; acl: string | null }>(
    `SELECT n.nspname, pg_catalog.pg_get_userbyid(n.nspowner) AS owner, n.nspacl::text AS acl FROM pg_catalog.pg_namespace n
      WHERE (n.oid >= ${USER_OBJECT} OR n.nspname = 'public') AND ${userSchemaFilter} AND ${notExtension("pg_catalog.pg_namespace", "n.oid")}`,
  )).map((s) => `${s.nspname} owner=${role(ctx, s.owner)} acl=${normalizeAcl(s.acl, ctx)}`);

  const rels = await sql<{ rel: string; relkind: string; owner: string; acl: string | null; rls: boolean; force: boolean; viewdef: string | null }>(
    `SELECT n.nspname || '.' || c.relname AS rel, c.relkind, pg_catalog.pg_get_userbyid(c.relowner) AS owner, c.relacl::text AS acl,
            c.relrowsecurity AS rls, c.relforcerowsecurity AS force,
            CASE WHEN c.relkind IN ('v', 'm') THEN md5(pg_catalog.pg_get_viewdef(c.oid)) END AS viewdef
       FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      WHERE c.oid >= ${USER_OBJECT} AND c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S') AND ${userSchemaFilter}
        AND ${notExtension("pg_catalog.pg_class", "c.oid")}`,
  );
  fp.relations = rels.map((r) => `${r.rel} kind=${r.relkind} owner=${role(ctx, r.owner)}`);
  fp["view definitions"] = rels.filter((r) => r.viewdef).map((r) => `${r.rel} md5=${r.viewdef}`);
  fp["row security"] = rels.filter((r) => r.rls || r.force).map((r) => `${r.rel} rls=${r.rls} force=${r.force}`);
  fp.grants = rels.map((r) => `${r.rel} ${normalizeAcl(r.acl, ctx)}`);

  // Columns: type, NOT NULL, default (digest), generated/identity, column grants (G6 security S2).
  fp.columns = (await sql<{ col: string; type: string; notnull: boolean; def: string | null; gen: string; ident: string; acl: string | null }>(
    `SELECT n.nspname || '.' || c.relname || '.' || a.attname AS col, pg_catalog.format_type(a.atttypid, a.atttypmod) AS type, a.attnotnull AS notnull,
            md5(pg_catalog.pg_get_expr(d.adbin, d.adrelid)) AS def, a.attgenerated::text AS gen, a.attidentity::text AS ident, a.attacl::text AS acl
       FROM pg_catalog.pg_attribute a
       JOIN pg_catalog.pg_class c ON c.oid = a.attrelid JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
       LEFT JOIN pg_catalog.pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
      WHERE a.attnum > 0 AND NOT a.attisdropped AND c.oid >= ${USER_OBJECT} AND c.relkind IN ('r', 'p', 'v', 'm', 'f') AND ${userSchemaFilter}
        AND ${notExtension("pg_catalog.pg_class", "c.oid")}`,
  )).map((x) => `${x.col} ${x.type}${x.notnull ? " NOT NULL" : ""} default=${x.def ?? "-"} gen=${x.gen || "-"} ident=${x.ident || "-"} acl=${normalizeAcl(x.acl, ctx)}`);

  // Constraints of tables and domains (CHECK, UNIQUE, PRIMARY KEY, FOREIGN KEY, EXCLUDE), by definition digest.
  // Plain NOT NULL rows (contype 'n', validated, inheritable) are left out: Postgres 18 (Neon) stores each
  // NOT NULL as a constraint row, Postgres 17 (the embedded baseline) does not, and NOT NULL is already
  // compared per column above. A NOT VALID or NO INHERIT NOT NULL is kept, so it still fails the check.
  fp.constraints = (await sql<{ owner: string; conname: string; contype: string; def: string; deferrable: boolean; deferred: boolean; validated: boolean }>(
    `SELECT coalesce(k.conrelid::regclass::text, k.contypid::regtype::text) AS owner, k.conname, k.contype::text AS contype,
            md5(pg_catalog.pg_get_constraintdef(k.oid)) AS def, k.condeferrable AS deferrable, k.condeferred AS deferred, k.convalidated AS validated
       FROM pg_catalog.pg_constraint k JOIN pg_catalog.pg_namespace n ON n.oid = k.connamespace
      WHERE k.oid >= ${USER_OBJECT} AND NOT (k.contype = 'n' AND k.convalidated AND NOT k.connoinherit) AND ${userSchemaFilter} AND ${notExtension("pg_catalog.pg_constraint", "k.oid")}`,
  )).map((x) => `${x.owner}.${x.conname} ${x.contype} md5=${x.def}${x.deferrable ? " DEFERRABLE" : ""}${x.deferred ? " DEFERRED" : ""}${x.validated ? "" : " NOT VALID"}`);

  fp.indexes = (await sql<{ idx: string; def: string; valid: boolean }>(
    `SELECT n.nspname || '.' || ci.relname AS idx, md5(pg_catalog.pg_get_indexdef(i.indexrelid)) AS def, i.indisvalid AS valid
       FROM pg_catalog.pg_index i JOIN pg_catalog.pg_class ci ON ci.oid = i.indexrelid JOIN pg_catalog.pg_namespace n ON n.oid = ci.relnamespace
      WHERE ci.oid >= ${USER_OBJECT} AND ${userSchemaFilter} AND ${notExtension("pg_catalog.pg_class", "ci.oid")}`,
  )).map((x) => `${x.idx} md5=${x.def}${x.valid ? "" : " INVALID"}`);

  // User-defined types: domains, enums, ranges, multiranges, base and stand-alone composite types (not row types of tables, not arrays).
  fp.types = (await sql<{ t: string; kind: string; owner: string; def: string }>(
    `SELECT n.nspname || '.' || t.typname AS t, t.typtype::text AS kind, pg_catalog.pg_get_userbyid(t.typowner) AS owner,
            md5(concat_ws('|', pg_catalog.format_type(t.typbasetype, t.typtypmod), t.typnotnull::text, t.typdefault,
                (SELECT string_agg(e.enumlabel, ',' ORDER BY e.enumsortorder) FROM pg_catalog.pg_enum e WHERE e.enumtypid = t.oid),
                (SELECT string_agg(a.attname || ' ' || pg_catalog.format_type(a.atttypid, a.atttypmod), ',' ORDER BY a.attnum)
                   FROM pg_catalog.pg_attribute a WHERE a.attrelid = t.typrelid AND a.attnum > 0 AND NOT a.attisdropped))) AS def
       FROM pg_catalog.pg_type t JOIN pg_catalog.pg_namespace n ON n.oid = t.typnamespace
      WHERE t.oid >= ${USER_OBJECT} AND ${userSchemaFilter} AND ${notExtension("pg_catalog.pg_type", "t.oid")}
        AND NOT (t.typcategory = 'A' AND t.typelem <> 0)
        AND (t.typrelid = 0 OR (SELECT c.relkind FROM pg_catalog.pg_class c WHERE c.oid = t.typrelid) = 'c')`,
  )).map((x) => `${x.t} kind=${x.kind} owner=${role(ctx, x.owner)} md5=${x.def}`);

  const fns = await sql<{ sig: string; kind: string; secdef: boolean; owner: string; body: string; acl: string | null; config: string[] | null }>(
    `SELECT p.oid::regprocedure::text AS sig, p.prokind AS kind, p.prosecdef AS secdef, pg_catalog.pg_get_userbyid(p.proowner) AS owner,
            md5(coalesce(p.prosrc, '') || '|' || coalesce(p.probin, '')) AS body, p.proacl::text AS acl, p.proconfig AS config
       FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
      WHERE p.oid >= ${USER_OBJECT} AND ${userSchemaFilter} AND ${notExtension("pg_catalog.pg_proc", "p.oid")}`,
  );
  fp.functions = fns.map((f) => `${f.sig} kind=${f.kind} secdef=${f.secdef} owner=${role(ctx, f.owner)} body=${f.body} config=${(f.config ?? []).join(";") || "-"}`);
  fp.grants.push(...fns.map((f) => `function ${f.sig} ${normalizeAcl(f.acl, ctx)}`));

  fp.triggers = (await sql<{ tbl: string; tgname: string; tgenabled: string; def: string }>(
    `SELECT t.tgrelid::regclass::text AS tbl, t.tgname, t.tgenabled, md5(pg_catalog.pg_get_triggerdef(t.oid)) AS def
       FROM pg_catalog.pg_trigger t WHERE NOT t.tgisinternal AND ${notExtension("pg_catalog.pg_trigger", "t.oid")}`,
  )).map((t) => `${t.tbl}.${t.tgname} enabled=${t.tgenabled} md5=${t.def}`);

  fp.rules = (await sql<{ rel: string; rulename: string; def: string }>(
    `SELECT schemaname || '.' || tablename AS rel, rulename, md5(definition) AS def FROM pg_catalog.pg_rules
      WHERE schemaname NOT IN ('pg_catalog', 'information_schema')`,
  )).map((r) => `${r.rel}.${r.rulename} md5=${r.def}`);
  fp["row security"].push(...(await sql<{ rel: string; policyname: string; def: string }>(
    `SELECT schemaname || '.' || tablename AS rel, policyname,
            md5(concat_ws('|', permissive, roles::text, cmd, qual, with_check)) AS def FROM pg_catalog.pg_policies`,
  )).map((p) => `policy ${p.rel}.${p.policyname} md5=${p.def}`));

  const [dbAcl] = await sql<{ acl: string }>(
    "SELECT coalesce(datacl, acldefault('d', datdba))::text AS acl FROM pg_catalog.pg_database WHERE datname = current_database()",
  );
  fp.grants.push(`database <db> ${normalizeAcl(dbAcl!.acl, ctx)}`);

  fp["default privileges"] = (await sql<{ grantor: string; nsp: string | null; objtype: string; acl: string }>(
    `SELECT pg_catalog.pg_get_userbyid(a.defaclrole) AS grantor, n.nspname AS nsp, a.defaclobjtype AS objtype, a.defaclacl::text AS acl
       FROM pg_catalog.pg_default_acl a LEFT JOIN pg_catalog.pg_namespace n ON n.oid = a.defaclnamespace`,
  ))
    .filter((d) => !ctx.ignoreRoles.has(d.grantor))
    .map((d) => `${role(ctx, d.grantor)} in ${d.nsp ?? "*"} on ${d.objtype}: ${normalizeAcl(d.acl, ctx)}`);

  fp.publications = (await sql<{ pubname: string }>("SELECT pubname FROM pg_catalog.pg_publication")).map((p) => p.pubname);
  fp.subscriptions = (await sql<{ subname: string }>("SELECT subname FROM pg_catalog.pg_subscription")).map((s) => s.subname);
  fp["foreign data"] = [
    ...(await sql<{ n: string }>(`SELECT fdwname AS n FROM pg_catalog.pg_foreign_data_wrapper WHERE oid >= ${USER_OBJECT}`)).map((r) => `wrapper ${r.n}`),
    ...(await sql<{ n: string }>("SELECT srvname AS n FROM pg_catalog.pg_foreign_server")).map((r) => `server ${r.n}`),
    ...(await sql<{ n: string; u: string }>("SELECT srvname AS n, usename AS u FROM pg_catalog.pg_user_mappings")).map((r) => `user mapping ${r.u}@${r.n}`),
  ];

  const [lo] = await sql<{ n: number }>("SELECT count(*)::int AS n FROM pg_catalog.pg_largeobject_metadata");
  fp["large objects"] = lo!.n ? [`${lo!.n} large object(s)`] : [];
  fp["replication slots"] = (await sql<{ slot_name: string; slot_type: string; database: string | null }>(
    "SELECT slot_name, slot_type, database FROM pg_catalog.pg_replication_slots",
  )).map((x) => `${x.slot_name} ${x.slot_type}${x.database ? ` on ${x.database === ctx.db ? "<db>" : x.database}` : ""}`);

  for (const c of CATEGORIES) fp[c] = [...new Set(fp[c])].sort();
  return fp;
}

/** Databases on the server (cluster-wide), for the allowlist check. */
export async function databaseNames(sql: Sql): Promise<string[]> {
  return (await sql<{ datname: string }>("SELECT datname FROM pg_catalog.pg_database ORDER BY 1")).map((d) => d.datname);
}

const MAX_LISTED = 20;
const listed = (items: string[]) => (items.length > MAX_LISTED ? [...items.slice(0, MAX_LISTED), `… ${items.length - MAX_LISTED} more`] : items).join("; ");

/**
 * One result per category (unexpected and missing objects named), plus the database allowlist.
 * `platform`: exact lines accepted as extras (NEON_PLATFORM_OBJECTS, production only), named in the detail.
 */
export function forensicChecks(
  target: Fingerprint,
  baseline: Fingerprint,
  dbs: { present: string[]; allowed: string[] },
  platform: Partial<Record<Category, readonly string[]>> = {},
): CheckResult[] {
  const results: CheckResult[] = CATEGORIES.map((c) => {
    const want = new Set(baseline[c]);
    const have = new Set(target[c]);
    const known = new Set(platform[c] ?? []);
    const neon = target[c].filter((x) => !want.has(x) && known.has(x));
    const extra = target[c].filter((x) => !want.has(x) && !known.has(x));
    const missing = baseline[c].filter((x) => !have.has(x));
    const name = `pre-pii: ${c} match the clean-migration baseline`;
    if (!extra.length && !missing.length) return { name, ok: true, detail: `${target[c].length} object(s)${neon.length ? ` (Neon platform: ${neon.join("; ")})` : ""}` };
    return { name, ok: false, detail: [extra.length ? `unexpected: ${listed(extra)}` : "", missing.length ? `missing: ${listed(missing)}` : ""].filter(Boolean).join(" | ") };
  });
  const allowed = new Set(dbs.allowed);
  const strange = dbs.present.filter((d) => !allowed.has(d));
  results.push(strange.length
    ? { name: "pre-pii: no database outside the allowlist", ok: false, detail: listed(strange) }
    : { name: "pre-pii: no database outside the allowlist", ok: true, detail: dbs.present.join(", ") });
  return results;
}

/** wal_level, reported (not compared): `logical` would let a replication slot stream every change out. */
export async function walLevelReport(sql: Sql): Promise<CheckResult> {
  const [w] = await sql<{ v: string }>("SELECT current_setting('wal_level') AS v");
  return { name: "pre-pii: wal_level (reported)", ok: true, detail: w!.v };
}

/**
 * Replication slots, publications and subscriptions not on the allowlist (security review 29/12, H1):
 * the pre-pii check is one moment; migrate-excel reads these again right before the load and right after
 * COMMIT, so a logical slot created after the gate (owner password leaked, wal_level=logical) is caught.
 * Lines: `slot <name> <type>`, `publication <name>`, `subscription <name>` (names only, never data).
 */
export function unexpectedReplication(
  rows: { slots: { slot_name: string; slot_type: string }[]; publications: string[]; subscriptions: string[] },
  allowedSlots: readonly string[],
): string[] {
  const ok = new Set(allowedSlots);
  return [
    ...rows.slots.map((x) => `${x.slot_name} ${x.slot_type}`).filter((x) => !ok.has(x)).map((x) => `slot ${x}`),
    ...rows.publications.map((n) => `publication ${n}`),
    ...rows.subscriptions.map((n) => `subscription ${n}`),
  ].sort();
}

/** Reads the three catalogs for `unexpectedReplication` (read-only). */
export async function replicationExtras(sql: Sql, allowedSlots: readonly string[]): Promise<string[]> {
  const slots = await sql<{ slot_name: string; slot_type: string }>("SELECT slot_name, slot_type FROM pg_catalog.pg_replication_slots");
  const publications = (await sql<{ n: string }>("SELECT pubname AS n FROM pg_catalog.pg_publication")).map((r) => r.n);
  const subscriptions = (await sql<{ n: string }>("SELECT subname AS n FROM pg_catalog.pg_subscription")).map((r) => r.n);
  return unexpectedReplication({ slots, publications, subscriptions }, allowedSlots);
}
