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
import { type Fingerprint, SYSTEM_DATABASES, databaseNames, fingerprint, forensicChecks, replicationExtras } from "../../scripts/lib/pre-pii";
import { dropDatabaseWhenIdle } from "../support/drop-db";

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
  for (const db of [baseDb, targetDb]) await dropDatabaseWhenIdle(admin, db);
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
    ["extensions", ["CREATE EXTENSION pg_trgm"], ["DROP EXTENSION IF EXISTS pg_trgm"], /extensions/, /pg_trgm [\d.]+ in public/],
    ["roles (connection limit)", ["ALTER ROLE gtm_app CONNECTION LIMIT 3"], ["ALTER ROLE gtm_app CONNECTION LIMIT -1"], /roles/, /gtm_app \[LOGIN CONNECTION LIMIT 3\]/],
    ["roles (valid until)", ["ALTER ROLE gtm_backup VALID UNTIL '2099-01-01T00:00:00Z'"], ["ALTER ROLE gtm_backup VALID UNTIL 'infinity'", "UPDATE pg_authid SET rolvaliduntil = NULL WHERE rolname = 'gtm_backup'"], /roles/, /gtm_backup \[LOGIN VALID UNTIL 2099/],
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

  const more: Array<[string, string[], string[], RegExp, RegExp]> = [
    ["columns (default)", ["ALTER TABLE gtm.auth_user ALTER COLUMN role SET DEFAULT 'admin'"], ["ALTER TABLE gtm.auth_user ALTER COLUMN role SET DEFAULT 'viewer'"], /columns/, /gtm\.auth_user\.role text NOT NULL default=/],
    ["columns (grant)", ["GRANT UPDATE (role) ON gtm.auth_user TO gtm_backup"], ["REVOKE UPDATE (role) ON gtm.auth_user FROM gtm_backup"], /columns/, /gtm\.auth_user\.role .*acl=gtm_backup=w\/<owner>/],
    ["columns (NOT NULL dropped)", ["ALTER TABLE gtm.auth_user ALTER COLUMN banned DROP NOT NULL"], ["ALTER TABLE gtm.auth_user ALTER COLUMN banned SET NOT NULL"], /columns/, /gtm\.auth_user\.banned boolean default/],
    ["types", ["CREATE TYPE public.pp_enum AS ENUM ('a', 'b')"], ["DROP TYPE IF EXISTS public.pp_enum"], /types/, /public\.pp_enum kind=e owner=<owner>/],
    ["large objects", ["SELECT lo_create(0)"], ["SELECT lo_unlink(oid) FROM pg_largeobject_metadata"], /large objects/, /1 large object/],
    ["replication slots", ["SELECT pg_create_physical_replication_slot('pp_slot')"], ["SELECT pg_drop_replication_slot('pp_slot')"], /replication slots/, /pp_slot physical/],
  ];

  it.each(more)("a planted change in %s fails that category by name", async (_label, plant, repair, name, detail) => {
    try {
      for (const q of plant) await target.query(q);
      const bad = await failures();
      expect(bad.filter((b) => name.test(b.name) && detail.test(b.detail ?? "")), JSON.stringify(bad)).toHaveLength(1);
    } finally {
      for (const q of repair) await target.query(q).catch(() => {});
    }
    expect(await failures()).toEqual([]);
  });

  it("a dropped unique index or CHECK constraint shows as missing by name", async () => {
    const [idx] = (await target.query<{ def: string }>("SELECT pg_get_indexdef('gtm.auth_account_provider_account_unique'::regclass) AS def")).rows;
    const [chk] = (await target.query<{ def: string }>("SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname = 'campaign_tags_name_nonempty'")).rows;
    try {
      await target.query("DROP INDEX gtm.auth_account_provider_account_unique");
      await target.query("ALTER TABLE gtm.campaign_tags DROP CONSTRAINT campaign_tags_name_nonempty");
      const bad = await failures();
      expect(bad.find((b) => /indexes/.test(b.name))?.detail).toMatch(/missing: gtm\.auth_account_provider_account_unique md5=/);
      expect(bad.find((b) => /constraints/.test(b.name))?.detail).toMatch(/missing: gtm\.campaign_tags\.campaign_tags_name_nonempty c md5=/);
    } finally {
      await target.query(idx!.def).catch(() => {});
      await target.query(`ALTER TABLE gtm.campaign_tags ADD CONSTRAINT campaign_tags_name_nonempty ${chk!.def}`).catch(() => {});
    }
    expect(await failures()).toEqual([]);
  });

  it("wal_level is reported, not compared", async () => {
    const { walLevelReport } = await import("../../scripts/lib/pre-pii");
    expect(await walLevelReport(sqlOf(target))).toMatchObject({ ok: true, detail: expect.stringMatching(/^(minimal|replica|logical)$/) });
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

describe("replication guard around the load (replicationExtras)", () => {
  it("is empty on a clean database and names a publication created afterwards", async () => {
    expect(await replicationExtras(sqlOf(target), [])).toEqual([]);
    await target.query(`CREATE PUBLICATION guard_pub_${suffix} FOR ALL TABLES`);
    try {
      expect(await replicationExtras(sqlOf(target), [])).toEqual([`publication guard_pub_${suffix}`]);
    } finally {
      await target.query(`DROP PUBLICATION IF EXISTS guard_pub_${suffix}`);
    }
    expect(await replicationExtras(sqlOf(target), [])).toEqual([]);
  });
});
