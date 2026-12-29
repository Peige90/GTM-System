// check:db --pre-pii pure parts (G6): ACL normalisation (owner → <owner>, Neon's own roles dropped) and the
// per-category comparison (unexpected and missing objects named, long lists cut, allowlisted databases).
import { describe, expect, it } from "vitest";
import { CATEGORIES, type Fingerprint, NEON_PLATFORM_OBJECTS, NEON_SYSTEM_ROLES, forensicChecks, normalizeAcl, unexpectedReplication } from "../../scripts/lib/pre-pii";

const empty = (): Fingerprint => Object.fromEntries(CATEGORIES.map((c) => [c, [] as string[]])) as Fingerprint;

describe("normalizeAcl", () => {
  const ctx = { owner: "neondb_owner", db: "neondb", ignoreRoles: new Set<string>(NEON_SYSTEM_ROLES) };
  it("writes the owner as <owner>, PUBLIC for the empty grantee, sorts, and drops entries of Neon's own roles", () => {
    expect(normalizeAcl("{neondb_owner=arwdDxtm/neondb_owner,gtm_app=arwd/neondb_owner,=r/neondb_owner,neon_superuser=r/neondb_owner}", ctx)).toBe(
      "<owner>=arwdDxtm/<owner>,PUBLIC=r/<owner>,gtm_app=arwd/<owner>",
    );
    expect(normalizeAcl(null, ctx)).toBe("-");
    expect(normalizeAcl("{cloud_admin=CTc/cloud_admin}", ctx)).toBe("-");
  });
  it("gives the same text for the Mac baseline owner and the production owner", () => {
    const mac = { owner: "gtm_owner", db: "gtm_baseline", ignoreRoles: new Set<string>() };
    expect(normalizeAcl("{gtm_backup=r/gtm_owner}", mac)).toBe(normalizeAcl("{gtm_backup=r/neondb_owner}", ctx));
  });
});

describe("forensicChecks", () => {
  it("passes when every category matches and names unexpected and missing objects otherwise", () => {
    const base = empty();
    base.relations = ["gtm.accounts kind=r owner=<owner>"];
    const same = forensicChecks({ ...empty(), relations: [...base.relations] }, base, { present: ["neondb", "postgres"], allowed: ["neondb", "postgres", "template0", "template1"] });
    expect(same.filter((r) => !r.ok)).toEqual([]);
    expect(same).toHaveLength(CATEGORIES.length + 1);

    const t = empty();
    t.roles = Array.from({ length: 25 }, (_, i) => `intruder${String(i).padStart(2, "0")} [LOGIN]`);
    const bad = forensicChecks(t, base, { present: ["neondb", "attacker_db"], allowed: ["neondb"] }).filter((r) => !r.ok);
    expect(bad.map((b) => b.name)).toEqual([
      "pre-pii: roles match the clean-migration baseline",
      "pre-pii: relations match the clean-migration baseline",
      "pre-pii: no database outside the allowlist",
    ]);
    expect(bad[0]!.detail).toMatch(/^unexpected: intruder00 \[LOGIN\];.*intruder19 \[LOGIN\]; … 5 more$/);
    expect(bad[1]!.detail).toBe("missing: gtm.accounts kind=r owner=<owner>");
    expect(bad[2]!.detail).toBe("attacker_db");
  });

  const dbs = { present: ["neondb"], allowed: ["neondb"] };
  const neonTarget = (): Fingerprint => ({
    ...empty(),
    roles: ["gtm_app [LOGIN]", "neon_extension_manager []", "neon_service [CREATEROLE CREATEDB LOGIN REPLICATION BYPASSRLS]", "token_roles []"],
    memberships: ["neon_service in neon_superuser"],
    "replication slots": ["wal_proposer_slot physical", "wal_retention_slot physical"],
  });
  const neonBase = (): Fingerprint => ({ ...empty(), roles: ["gtm_app [LOGIN]"] });

  it("accepts Neon's own roles, membership and physical slots only as exact lines, and names them", () => {
    const ok = forensicChecks(neonTarget(), neonBase(), dbs, NEON_PLATFORM_OBJECTS);
    expect(ok.filter((r) => !r.ok)).toEqual([]);
    expect(ok.find((r) => r.name === "pre-pii: roles match the clean-migration baseline")!.detail).toBe(
      "4 object(s) (Neon platform: neon_extension_manager []; neon_service [CREATEROLE CREATEDB LOGIN REPLICATION BYPASSRLS]; token_roles [])",
    );
    // Without the allowlist (a local target) the same objects fail.
    expect(forensicChecks(neonTarget(), neonBase(), dbs).filter((r) => !r.ok).map((r) => r.name)).toEqual([
      "pre-pii: roles match the clean-migration baseline",
      "pre-pii: memberships match the clean-migration baseline",
      "pre-pii: replication slots match the clean-migration baseline",
    ]);
    // A project without them still passes (not required).
    expect(forensicChecks(neonBase(), neonBase(), dbs, NEON_PLATFORM_OBJECTS).filter((r) => !r.ok)).toEqual([]);
  });

  it("still fails a Neon-named object whose attributes, membership or slot type differ", () => {
    const t = neonTarget();
    t.roles = t.roles.map((r) => (r === "token_roles []" ? "token_roles [LOGIN]" : r));
    t.memberships = [...t.memberships, "neon_service in gtm_app"];
    t["replication slots"] = [...t["replication slots"], "wal_proposer_slot logical on <db>", "exfil logical on <db>"];
    const bad = forensicChecks(t, neonBase(), dbs, NEON_PLATFORM_OBJECTS).filter((r) => !r.ok);
    expect(bad.map((b) => b.name)).toEqual([
      "pre-pii: roles match the clean-migration baseline",
      "pre-pii: memberships match the clean-migration baseline",
      "pre-pii: replication slots match the clean-migration baseline",
    ]);
    expect(bad[0]!.detail).toBe("unexpected: token_roles [LOGIN]");
    expect(bad[1]!.detail).toBe("unexpected: neon_service in gtm_app");
    expect(bad[2]!.detail).toBe("unexpected: wal_proposer_slot logical on <db>; exfil logical on <db>");
  });
});

describe("unexpectedReplication (guard around the load)", () => {
  const neonSlots = NEON_PLATFORM_OBJECTS["replication slots"]!;
  it("accepts only Neon's two physical slots on production and nothing on a local target", () => {
    const rows = { slots: [{ slot_name: "wal_proposer_slot", slot_type: "physical" }, { slot_name: "wal_retention_slot", slot_type: "physical" }], publications: [], subscriptions: [] };
    expect(unexpectedReplication(rows, neonSlots)).toEqual([]);
    expect(unexpectedReplication(rows, [])).toEqual(["slot wal_proposer_slot physical", "slot wal_retention_slot physical"]);
  });
  it("names any logical slot (even with a Neon name), publication or subscription", () => {
    const rows = {
      slots: [{ slot_name: "wal_proposer_slot", slot_type: "logical" }, { slot_name: "x", slot_type: "logical" }],
      publications: ["everything"],
      subscriptions: ["sub1"],
    };
    expect(unexpectedReplication(rows, neonSlots)).toEqual(["publication everything", "slot wal_proposer_slot logical", "slot x logical", "subscription sub1"]);
  });
});
