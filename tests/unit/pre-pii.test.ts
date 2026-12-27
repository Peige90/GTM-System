// check:db --pre-pii pure parts (G6): ACL normalisation (owner → <owner>, Neon's own roles dropped) and the
// per-category comparison (unexpected and missing objects named, long lists cut, allowlisted databases).
import { describe, expect, it } from "vitest";
import { CATEGORIES, type Fingerprint, NEON_SYSTEM_ROLES, forensicChecks, normalizeAcl } from "../../scripts/lib/pre-pii";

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
});
