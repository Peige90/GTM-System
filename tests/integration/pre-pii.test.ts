// check:db --pre-pii forensics (build plan §3.4, G6): a freshly migrated target
// matches a freshly migrated baseline; each kind of planted object (role,
// membership, role setting, extension, event trigger, function, trigger, view,
// rule, row security, grant, default privilege, publication, foreign data,
// schema, database) fails its own category by name, and a removed object shows
// as missing. Every case repairs what it broke, so the cases run in any order.
import { randomBytes } from "node:crypto";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import type { Sql } from "../../scripts/lib/db-checks";
import { runMigrations } from "../../scripts/lib/migrate";
import { type Fingerprint, SYSTEM_DATABASES, databaseNames, fingerprint, forensicChecks } from "../../scripts/lib/pre-pii";

const suffix = randomBytes(4).toString("hex");
const admin = new Pool({ connectionString: inject("ownerUrl"), max: 1 });
const urlFor = (db: string) => {
  const u = new URL(inject("ownerUrl"));
  u.pathname = `/${db}`;
  return u.toString();
};
const baseDb = `gtm_pp_base_${suffix}`;
const targetDb = `gtm_pp_target_${suffix}`;
let target: Pool;
let baseline: Fingerprint;
let allowed: string[];

const sqlOf = (pool: Pool): Sql => async (text, params) => (await pool.query(text, params)).rows;

beforeAll(async () => {
  for (const db of [baseDb, targetDb]) await admin.query(`CREATE DATABASE ${db}`);
  const base = new Pool({ connectionString: urlFor(baseDb), max: 1 });
  target = new Pool({ connectionString: urlFor(targetDb), max: 1 });
  await runMigrations(base, "test");
  await runMigrations(target, "test");
  baseline = await fingerprint(sqlOf(base));
  await base.end();
  // The shared test server holds other databases; the allowlist is what exists now (cases add one).
  allowed = await databaseNames(sqlOf(admin));
});
afterAll(async () => {
  await target.end();
  for (const db of [baseDb, targetDb]) await admin.query(`DROP DATABASE IF EXISTS ${db} WITH (FORCE)`);
  await admin.end();
});

async function failures() {
  const fp = await fingerprint(sqlOf(target));
  return forensicChecks(fp, baseline, { present: await databaseNames(sqlOf(admin)), allowed }).filter((r) => !r.ok);
}

describe("check:db --pre-pii forensics", () => {
  it("a freshly migrated database matches the baseline, every schema included", async () => {
    const fp = await fingerprint(sqlOf(target));
    const results = forensicChecks(fp, baseline, { present: await databaseNames(sqlOf(admin)), allowed });
    expect(results.filter((r) => !r.ok)).toEqual([]);
    expect(fp.relations.some((r) => r.startsWith("gtm.accounts "))).toBe(true);
    expect(fp.schemas.some((s) => s.startsWith("public "))).toBe(true);
    // The owner and the database are normalised, so a Mac baseline compares with Neon.
    expect(fp["default privileges"].join("\n")).toContain("<owner>");
    expect(fp.grants.some((g) => g.startsWith("database <db> "))).toBe(true);
  });

  const cases: Array<[string, string[], string[], RegExp, RegExp]> = [
    ["roles", [`CREATE ROLE gtm_pp_intruder_${suffix} LOGIN`], [`DROP ROLE IF EXISTS gtm_pp_intruder_${suffix}`], /roles/, /unexpected: gtm_pp_intruder/],
    ["memberships", ["GRANT pg_read_all_data TO gtm_app"], ["REVOKE pg_read_all_data FROM gtm_app"], /memberships/, /gtm_app in pg_read_all_data/],
    ["role settings", ["ALTER ROLE gtm_app SET search_path = public"], ["ALTER ROLE gtm_app RESET ALL"], /role settings/, /gtm_app@\*: search_path=public/],
    ["extensions", ["CREATE EXTENSION pg_trgm"], ["DROP EXTENSION IF EXISTS pg_trgm"], /extensions/, /pg_trgm in public/],
    [
      "event triggers",
      ["CREATE FUNCTION public.pp_evt() RETURNS event_trigger LANGUAGE plpgsql AS $$ BEGIN END $$", "CREATE EVENT TRIGGER pp_evt ON ddl_command_start EXECUTE FUNCTION public.pp_evt()"],
      ["DROP EVENT TRIGGER IF EXISTS pp_evt", "DROP FUNCTION IF EXISTS public.pp_evt()"],
      /event triggers/,
      /pp_evt on ddl_command_start/,
    ],
    ["functions", ["CREATE FUNCTION public.pp_fn() RETURNS int LANGUAGE sql AS 'SELECT 1'"], ["DROP FUNCTION IF EXISTS public.pp_fn()"], /functions/, /pp_fn\(\) kind=f secdef=false owner=<owner>/],
    [
      "triggers",
      ["CREATE FUNCTION gtm.pp_trg() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$", "CREATE TRIGGER pp_trg BEFORE INSERT ON gtm.accounts FOR EACH ROW EXECUTE FUNCTION gtm.pp_trg()"],
      ["DROP TRIGGER IF EXISTS pp_trg ON gtm.accounts", "DROP FUNCTION IF EXISTS gtm.pp_trg()"],
      /triggers/,
      /gtm\.accounts\.pp_trg enabled=O/,
    ],
    ["view definitions", ["CREATE VIEW public.pp_view AS SELECT 1 AS one"], ["DROP VIEW IF EXISTS public.pp_view"], /view definitions/, /public\.pp_view md5=/],
    ["rules", ["CREATE RULE pp_rule AS ON INSERT TO gtm.campaign_tags DO ALSO NOTHING"], ["DROP RULE IF EXISTS pp_rule ON gtm.campaign_tags"], /rules/, /gtm\.campaign_tags\.pp_rule/],
    ["row security", ["ALTER TABLE gtm.accounts ENABLE ROW LEVEL SECURITY"], ["ALTER TABLE gtm.accounts DISABLE ROW LEVEL SECURITY"], /row security/, /gtm\.accounts rls=true/],
    ["grants", ["GRANT SELECT ON gtm.accounts TO PUBLIC"], ["REVOKE SELECT ON gtm.accounts FROM PUBLIC"], /grants/, /gtm\.accounts .*PUBLIC=r/],
    ["default privileges (extra)", ["ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO gtm_backup"], ["ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE SELECT ON TABLES FROM gtm_backup"], /default privileges/, /unexpected: <owner> in public on r: gtm_backup=r\/<owner>/],
    [
      "default privileges (missing)",
      ["ALTER DEFAULT PRIVILEGES IN SCHEMA gtm REVOKE SELECT ON SEQUENCES FROM gtm_backup"],
      ["ALTER DEFAULT PRIVILEGES IN SCHEMA gtm GRANT SELECT ON SEQUENCES TO gtm_backup"],
      /default privileges/,
      /missing: <owner> in gtm on S:/,
    ],
    ["publications", ["CREATE PUBLICATION pp_pub FOR ALL TABLES"], ["DROP PUBLICATION IF EXISTS pp_pub"], /publications/, /pp_pub/],
    [
      "foreign data",
      ["CREATE FOREIGN DATA WRAPPER pp_fdw", "CREATE SERVER pp_srv FOREIGN DATA WRAPPER pp_fdw", "CREATE USER MAPPING FOR gtm_app SERVER pp_srv"],
      ["DROP USER MAPPING IF EXISTS FOR gtm_app SERVER pp_srv", "DROP SERVER IF EXISTS pp_srv", "DROP FOREIGN DATA WRAPPER IF EXISTS pp_fdw"],
      /foreign data/,
      /server pp_srv.*user mapping gtm_app@pp_srv.*wrapper pp_fdw|wrapper pp_fdw/,
    ],
    ["schemas", ["CREATE SCHEMA pp_sneaky"], ["DROP SCHEMA IF EXISTS pp_sneaky"], /schemas/, /pp_sneaky owner=<owner>/],
  ];

  it.each(cases)("a planted object in %s fails that category by name", async (_label, plant, repair, name, detail) => {
    try {
      for (const s of plant) await target.query(s);
      const bad = await failures();
      const hit = bad.filter((b) => name.test(b.name) && detail.test(b.detail ?? ""));
      expect(hit, JSON.stringify(bad)).toHaveLength(1);
    } finally {
      for (const s of repair) await target.query(s).catch(() => {});
    }
    expect(await failures()).toEqual([]);
  });

  it("a database outside the allowlist fails (production allowlist: app database + postgres, template0, template1)", async () => {
    const extra = `gtm_pp_extra_${suffix}`;
    try {
      await admin.query(`CREATE DATABASE ${extra}`);
      expect((await failures()).map((f) => [f.name, f.detail])).toEqual([["pre-pii: no database outside the allowlist", extra]]);
    } finally {
      await admin.query(`DROP DATABASE IF EXISTS ${extra}`);
    }
    expect(await failures()).toEqual([]);
    expect([...SYSTEM_DATABASES]).toEqual(["postgres", "template0", "template1"]);
  });
});
