// Unit tests for the pure doctor checks and runDoctor over fake probes.
import { describe, expect, it } from "vitest";
import {
  checkFileVault,
  checkKeychainAcl,
  checkNode,
  checkPgDump,
  checkProdEnv,
  checkVercelCli,
  checkVercelEnv,
  checkVercelLinked,
  formatRows,
  parseDecryptAcl,
  parseVercelEnvList,
} from "../../scripts/setup/checks";
import { type DoctorProbes, runDoctor } from "../../scripts/setup/doctor-core";
import { keychainServices } from "../../scripts/lib/keychain";
import { PRODUCTION_VAR_NAMES, VERCEL_CLI_VERSION } from "../../scripts/setup/vercel-env-core";

const ALL_PROD = PRODUCTION_VAR_NAMES.map((key) => ({ key, targets: ["production"] }));

describe("doctor checks", () => {
  it("Node 22.x only", () => {
    expect(checkNode("v22.23.4").status).toBe("PASS");
    expect(checkNode("v24.1.0").status).toBe("FAIL");
  });

  it("FileVault on/off", () => {
    expect(checkFileVault("FileVault is On.\n").status).toBe("PASS");
    expect(checkFileVault("FileVault is Off.\n").status).toBe("FAIL");
    expect(checkFileVault(null).status).toBe("FAIL");
  });

  it("pg_dump major against GTM_PROD_PG_MAJOR", () => {
    expect(checkPgDump("pg_dump (PostgreSQL) 17.6\n", 17).status).toBe("PASS");
    expect(checkPgDump("pg_dump (PostgreSQL) 18.1 (Homebrew)\n", 17).status).toBe("PASS");
    expect(checkPgDump("pg_dump (PostgreSQL) 16.9\n", 17).status).toBe("FAIL");
    expect(checkPgDump(null, 17).status).toBe("TODO");
    expect(checkPgDump("pg_dump (PostgreSQL) 17.6\n", null).status).toBe("TODO");
  });

  it("Vercel CLI must be the pinned version and the project linked", () => {
    expect(checkVercelCli(`${VERCEL_CLI_VERSION}\n`, VERCEL_CLI_VERSION).status).toBe("PASS");
    expect(checkVercelCli("41.0.0\n", VERCEL_CLI_VERSION).status).toBe("FAIL");
    expect(checkVercelCli(null, VERCEL_CLI_VERSION).status).toBe("TODO");
    expect(checkVercelLinked('{"projectId":"prj_1","orgId":"team_1"}').status).toBe("PASS");
    expect(checkVercelLinked(null).status).toBe("TODO");
    expect(checkVercelLinked("{").status).toBe("FAIL");
  });

  it("vercel env ls: stray DB variables and Preview/Development variables fail; values are dropped", () => {
    const json = JSON.stringify({
      envs: [
        { key: "APP_DATABASE_URL", value: "postgres://gtm_app:VALUEMARK@h/db", target: ["production"], type: "encrypted" },
        { key: "DATABASE_URL", value: "VALUEMARK", target: ["production", "preview", "development"] },
        { key: "PGPASSWORD", value: "VALUEMARK", target: "preview" },
        { key: "POSTGRES_PRISMA_URL", target: ["development"] },
      ],
    });
    const entries = parseVercelEnvList(`Vercel CLI 69.2.0\n${json}`);
    expect(JSON.stringify(entries)).not.toContain("VALUEMARK");
    const rows = checkVercelEnv(entries, PRODUCTION_VAR_NAMES);
    expect(rows.map((r) => r.status)).toEqual(["FAIL", "FAIL", "TODO"]);
    expect(rows[0]!.detail).toMatch(/DATABASE_URL.*PGPASSWORD.*POSTGRES_PRISMA_URL/);
    expect(rows[0]!.detail).not.toMatch(/APP_DATABASE_URL/);
    expect(JSON.stringify(rows)).not.toContain("VALUEMARK");
  });

  it("vercel env ls: the expected Production set passes; an array shape parses too", () => {
    expect(checkVercelEnv(ALL_PROD, PRODUCTION_VAR_NAMES).every((r) => r.status === "PASS")).toBe(true);
    expect(parseVercelEnvList(JSON.stringify([{ key: "A", target: ["Production"] }]))).toEqual([{ key: "A", targets: ["production"] }]);
    expect(() => parseVercelEnvList("not json")).toThrow();
  });

  it("malformed vercel env ls JSON gives a fixed message that never quotes the input", () => {
    const malformed = '{"envs":[{"key":"BETTER_AUTH_SECRET","value":"VALUEMARK123", oops}]}';
    let message = "";
    try {
      parseVercelEnvList(malformed);
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).toBe("vercel env ls did not return valid JSON");
    expect(message).not.toContain("VALUEMARK");
  });

  const dump = (svc: string, decryptApps: string) => `keychain: "/x/login.keychain-db"
version: 256
class: "genp"
attributes:
    "acct"<blob>="gtm"
    "svce"<blob>="${svc}"
access: 3 entries
    entry 0:
        authorizations (6): decrypt derive export_clear export_wrapped mac sign
        don't-require-password
        description: ${svc}
${decryptApps}
    entry 1:
        authorizations (1): encrypt
        don't-require-password
        description: ${svc}
        applications: <null>
    entry 2:
        authorizations (1): change_acl
        don't-require-password
        description: ${svc}
        applications (0):
`;
  const none = "        applications (0):";
  const security = '        applications (1):\n            0: /usr/bin/security (OK)\n                requirement: identifier "com.apple.security" and anchor apple';

  it("parses the decrypt ACL of gtm items only", () => {
    const text = dump("gtm-admin", none) + dump("gtm-app", security) + dump("someone-else", security);
    expect(parseDecryptAcl(text, ["gtm-admin", "gtm-app", "gtm-backup"])).toEqual({
      "gtm-admin": [],
      "gtm-app": ["/usr/bin/security"],
      "gtm-backup": null,
    });
  });

  it("ACL: admin/auth-secret must ask, app/backup/cron must trust security", () => {
    const ok = dump("gtm-admin", none) + dump("gtm-auth-secret", none) + dump("gtm-app", security);
    expect(checkKeychainAcl(ok, ["gtm-admin", "gtm-auth-secret"], ["gtm-app"]).status).toBe("PASS");
    const alwaysAllowed = dump("gtm-admin", security);
    const r = checkKeychainAcl(alwaysAllowed, ["gtm-admin"], []);
    expect(r.status).toBe("FAIL");
    expect(r.detail).toMatch(/Always Allow/);
    expect(checkKeychainAcl(dump("gtm-app", none), [], ["gtm-app"]).status).toBe("FAIL");
    expect(checkKeychainAcl(null, [], []).status).toBe("TODO");
  });

  it("prod.env: missing is TODO, invalid is FAIL", () => {
    expect(checkProdEnv(null).status).toBe("PASS");
    expect(checkProdEnv("/x/prod.env not found. Create it").status).toBe("TODO");
    expect(checkProdEnv("/x/prod.env must have mode 600").status).toBe("FAIL");
  });
});

describe("runDoctor over fake probes", () => {
  const services = keychainServices("gtm-");
  const base: DoctorProbes = {
    nodeVersion: "v22.23.4",
    fileVault: () => "FileVault is On.",
    pgDumpVersion: () => "pg_dump (PostgreSQL) 17.6",
    prodEnv: () => ({ file: "/x", poolerHost: "a-pooler.b.c", directHost: "a.b.c", database: "neondb", ownerRole: "neondb_owner", url: "https://g.example.com", pgMajor: 17 }),
    keychainHas: () => true,
    keychainDump: () => null,
    vercelVersion: () => VERCEL_CLI_VERSION,
    vercelProjectJson: () => '{"projectId":"p","orgId":"o"}',
    vercelEnvJson: () => JSON.stringify(ALL_PROD.map((e) => ({ key: e.key, target: e.targets }))),
  };

  it("a finished setup has no FAIL", () => {
    const rows = runDoctor({ ...base, keychainHas: (s) => !s.endsWith(".next") }, services);
    expect(rows.filter((r) => r.status === "FAIL")).toEqual([]);
    expect(rows.find((r) => r.check.startsWith("MFA"))!.status).toBe("TODO");
  });

  it("a fresh Mac shows TODOs, not crashes", () => {
    const rows = runDoctor(
      {
        ...base,
        pgDumpVersion: () => null,
        prodEnv: () => {
          throw new Error("/Users/x/.config/gtm/prod.env not found.");
        },
        keychainHas: () => false,
        vercelProjectJson: () => null,
      },
      services,
    );
    expect(rows.filter((r) => r.status === "FAIL")).toEqual([]);
    expect(rows.filter((r) => r.status === "TODO").length).toBeGreaterThanOrEqual(8);
    expect(formatRows(rows).join("\n")).toMatch(/fix: pnpm setup:keychain/);
  });

  it("flags an unfinished rotation and stray Vercel DB variables", () => {
    const rows = runDoctor(
      {
        ...base,
        vercelEnvJson: () => JSON.stringify([...ALL_PROD, { key: "DATABASE_URL", targets: ["production"] }].map((e) => ({ key: e.key, target: e.targets }))),
      },
      services,
    );
    expect(rows.filter((r) => r.status === "FAIL").map((r) => r.check)).toEqual([
      "Keychain: no unfinished rotation",
      "Vercel: no DB variable except APP_DATABASE_URL (phase 0)",
    ]);
  });
});
