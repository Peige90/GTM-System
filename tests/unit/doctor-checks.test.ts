// Unit tests for the pure doctor checks and runDoctor over fake probes.
import { describe, expect, it } from "vitest";
import {
  checkEnvFiles,
  checkFileVault,
  checkGoogleAdminSubs,
  checkGoogleKeychain,
  checkGoogleVercelEnv,
  findEnvFiles,
  checkKeychainAcl,
  checkNode,
  checkProdEnv,
  checkVercelCli,
  checkVercelEnv,
  checkVercelLinked,
  formatRows,
  parseDecryptAcl,
  parseVercelEnvList,
} from "../../scripts/setup/checks";
import { type DoctorProbes, runDoctor } from "../../scripts/setup/doctor-core";
import { googleKeychainServices, keychainServices } from "../../scripts/lib/keychain";
import { generateBackupKeyPair, generateSigningKeyPair } from "../../src/server/backup/envelope";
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


  it("Vercel CLI must be the pinned version and the project linked", () => {
    expect(checkVercelCli(`${VERCEL_CLI_VERSION}\n`, VERCEL_CLI_VERSION).status).toBe("PASS");
    expect(checkVercelCli("41.0.0\n", VERCEL_CLI_VERSION).status).toBe("FAIL");
    expect(checkVercelCli(null, VERCEL_CLI_VERSION).status).toBe("TODO");
    expect(checkVercelLinked('{"projectId":"prj_1","orgId":"team_1"}').status).toBe("PASS");
    expect(checkVercelLinked(null).status).toBe("TODO");
    expect(checkVercelLinked("{").status).toBe("FAIL");
  });

  it("vercel link: a git-repo link (.vercel/repo.json) counts when exactly one project has the app directory", () => {
    const repo = (projects: unknown[]) => JSON.stringify({ remoteName: "origin", projects });
    const gtm = { id: "prj_1", name: "gtm-database", directory: ".", orgId: "team_1" };
    expect(checkVercelLinked(null, repo([gtm]))).toMatchObject({ status: "PASS", detail: "repo.json: gtm-database (directory .)" });
    expect(checkVercelLinked(null, repo([{ ...gtm, directory: "apps/other" }, gtm]))).toMatchObject({ status: "PASS" });
    expect(checkVercelLinked(null, repo([{ ...gtm, directory: "apps/web" }]))).toMatchObject({ status: "FAIL", detail: expect.stringMatching(/links no project to this app's directory/) });
    expect(checkVercelLinked(null, repo([]))).toMatchObject({ status: "FAIL" });
    expect(checkVercelLinked(null, repo([gtm, { ...gtm, id: "prj_2", name: "second" }]))).toMatchObject({ status: "FAIL", detail: expect.stringMatching(/2 projects .*ambiguous/) });
    expect(checkVercelLinked(null, "{")).toMatchObject({ status: "FAIL", detail: "repo.json unreadable" });
    expect(checkVercelLinked(null, null).status).toBe("TODO");
    // A directory link wins when both exist.
    expect(checkVercelLinked('{"projectId":"prj_1","orgId":"team_1"}', repo([]))).toMatchObject({ status: "PASS", detail: "project.json" });
  });

  const MIXED = JSON.stringify({
    envs: [
      { key: "APP_DATABASE_URL", value: "postgres://gtm_app:VALUEMARK@h/db", target: ["production"], type: "encrypted" },
      { key: "DATABASE_URL", value: "VALUEMARK", target: ["production", "preview", "development"] },
      { key: "PGPASSWORD", value: "VALUEMARK", target: "preview" },
      { key: "POSTGRES_PRISMA_URL", target: ["development"] },
    ],
  });
  const PROD_ONLY_INTEGRATION = [...ALL_PROD, { key: "DATABASE_URL", targets: ["production"] }, { key: "PGPASSWORD", targets: ["production"] }];
  const integrationRows = (rows: ReturnType<typeof checkVercelEnv>) => rows.slice(0, 2).map((r) => r.status);
  const decided = (value: "production-only" | "all-envs-accepted") => ({ integrationScope: { value, decidedAt: "2026-12-17T10:00:00.000Z" } });

  it("integration variables only in Production: WARN accepted 17/12, whatever the decision", () => {
    for (const d of [{}, decided("production-only"), decided("all-envs-accepted")]) {
      const rows = checkVercelEnv(PROD_ONLY_INTEGRATION, PRODUCTION_VAR_NAMES, d);
      expect(integrationRows(rows)).toEqual(["WARN", "PASS"]);
      expect(rows[0]!.detail).toMatch(/accepted 17\/12/);
      expect(rows[0]!.detail).not.toMatch(/APP_DATABASE_URL/);
      expect(rows.filter((r) => r.status === "FAIL")).toEqual([]);
    }
  });

  it("integration variables in Preview/Development with no decision recorded: FAIL; values are dropped", () => {
    const entries = parseVercelEnvList(`Vercel CLI 69.2.0\n${MIXED}`);
    expect(JSON.stringify(entries)).not.toContain("VALUEMARK");
    const rows = checkVercelEnv(entries, PRODUCTION_VAR_NAMES);
    expect(rows.map((r) => r.status)).toEqual(["WARN", "FAIL", "PASS", "TODO"]);
    expect(rows[1]!.detail).toMatch(/DATABASE_URL.*PGPASSWORD.*POSTGRES_PRISMA_URL/);
    expect(rows[1]!.fix).toMatch(/setup:decide integration-scope/);
    expect(JSON.stringify(rows)).not.toContain("VALUEMARK");
  });

  it("integration variables in Preview/Development with all-envs-accepted: WARN citing the decision", () => {
    const rows = checkVercelEnv(parseVercelEnvList(MIXED), PRODUCTION_VAR_NAMES, decided("all-envs-accepted"));
    expect(integrationRows(rows)).toEqual(["WARN", "WARN"]);
    expect(rows[1]!.detail).toMatch(/all-envs-accepted \(2026-12-17T10:00:00\.000Z\)/);
  });

  it("integration variables in Preview/Development with production-only recorded: FAIL, decision not applied", () => {
    const rows = checkVercelEnv(parseVercelEnvList(MIXED), PRODUCTION_VAR_NAMES, decided("production-only"));
    expect(integrationRows(rows)).toEqual(["WARN", "FAIL"]);
    expect(rows[1]!.detail).toMatch(/production-only \(2026-12-17T10:00:00\.000Z\) not applied/);
  });

  it("no integration variables at all: PASS, mentioning a recorded decision", () => {
    const rows = checkVercelEnv(ALL_PROD, PRODUCTION_VAR_NAMES, decided("production-only"));
    expect(integrationRows(rows)).toEqual(["PASS", "PASS"]);
    expect(rows[1]!.detail).toMatch(/production-only/);
  });

  it("app variables outside Production still FAIL", () => {
    const rows = checkVercelEnv([...ALL_PROD, { key: "CRON_SECRET", targets: ["preview"] }], PRODUCTION_VAR_NAMES, decided("all-envs-accepted"));
    expect(rows.find((r) => r.check === "Vercel: app variables only in Production")).toMatchObject({ status: "FAIL", detail: "CRON_SECRET (preview)" });
  });

  it("exactly BLOB_STORE_ID and BLOB_WEBHOOK_PUBLIC_KEY are left to the Blob store row; any other BLOB_* outside Production FAILs here", () => {
    const blob = ["BLOB_STORE_ID", "BLOB_WEBHOOK_PUBLIC_KEY"].map((key) => ({ key, targets: ["production", "preview", "development"] }));
    const rows = checkVercelEnv([...ALL_PROD, ...blob], PRODUCTION_VAR_NAMES, decided("production-only"));
    expect(rows.find((r) => r.check === "Vercel: app variables only in Production")!.status).toBe("PASS");
    const other = checkVercelEnv([...ALL_PROD, { key: "BLOB_READ_WRITE_TOKEN", targets: ["preview"] }], PRODUCTION_VAR_NAMES, decided("production-only"));
    expect(other.find((r) => r.check === "Vercel: app variables only in Production")).toMatchObject({ status: "FAIL", detail: "BLOB_READ_WRITE_TOKEN (preview)" });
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

  it("env files written by the Vercel CLI: names only, FAIL when present", () => {
    const found = findEnvFiles(
      [".env", ".env.local", ".env.development.local", ".env.production.local", ".env.example", ".envrc", "package.json", ".vercel"],
      [".env.production.local", ".env.preview.local", "project.json", "README.txt"],
    );
    expect(found).toEqual([
      ".env",
      ".env.development.local",
      ".env.local",
      ".env.production.local",
      ".vercel/.env.preview.local",
      ".vercel/.env.production.local",
    ]);
    const r = checkEnvFiles(found);
    expect(r.status).toBe("FAIL");
    expect(r.detail).toBe(found.join(", "));
    expect(checkEnvFiles(findEnvFiles(["package.json", ".env.example"], ["project.json"])).status).toBe("PASS");
  });

  it("prod.env: missing is TODO, invalid is FAIL", () => {
    expect(checkProdEnv(null).status).toBe("PASS");
    expect(checkProdEnv("/x/prod.env not found. Create it").status).toBe("TODO");
    expect(checkProdEnv("/x/prod.env must have mode 600").status).toBe("FAIL");
  });
});

// Backup keys of a finished setup: Keychain public values that match what trust.ts pins.
const enc = generateBackupKeyPair();
const cronK = generateSigningKeyPair();
const macK = generateSigningKeyPair();
const backupKeys: Pick<DoctorProbes, "keychainPublic" | "pinnedTrust"> = {
  keychainPublic: (s) => (s.endsWith("backup-public-key") ? enc.publicKey : s.endsWith("backup-cron-verify-key") ? cronK.verifyKey : s.endsWith("backup-mac-verify-key") ? macK.verifyKey : null),
  pinnedTrust: () => ({ encryptionKeyId: enc.keyId, signerIds: [cronK.signerId, macK.signerId] }),
};

describe("runDoctor over fake probes", () => {
  const services = keychainServices("gtm-");
  const base: DoctorProbes = {
    ...backupKeys,
    nodeVersion: "v22.23.4",
    fileVault: () => "FileVault is On.",
    prodEnv: () => ({ file: "/x", poolerHost: "a-pooler.b.c", directHost: "a.b.c", database: "neondb", ownerRole: "neondb_owner", url: "https://g.example.com", pgMajor: 17 }),
    keychainHas: () => true,
    keychainDump: () => null,
    vercelVersion: () => VERCEL_CLI_VERSION,
    vercelProjectJson: () => '{"projectId":"p","orgId":"o"}',
    vercelEnvJson: () => JSON.stringify(ALL_PROD.map((e) => ({ key: e.key, target: e.targets }))),
    decisions: () => ({ integrationScope: { value: "production-only", decidedAt: "2026-12-17T10:00:00.000Z" } }),
    envFiles: () => [],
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

  it("flags an unfinished rotation; integration variables in Production only WARN", () => {
    const rows = runDoctor(
      {
        ...base,
        vercelEnvJson: () => JSON.stringify([...ALL_PROD, { key: "DATABASE_URL", targets: ["production"] }].map((e) => ({ key: e.key, target: e.targets }))),
      },
      services,
    );
    expect(rows.filter((r) => r.status === "FAIL").map((r) => r.check)).toEqual(["Keychain: no unfinished rotation"]);
    expect(rows.find((r) => r.check === "Vercel: Neon integration variables in Production")!.status).toBe("WARN");
  });

  it("an env file pulled by the Vercel CLI makes the doctor FAIL", () => {
    const rows = runDoctor({ ...base, keychainHas: (s) => !s.endsWith(".next"), envFiles: () => [".env.local"] }, services);
    expect(rows.filter((r) => r.status === "FAIL").map((r) => [r.check, r.detail])).toEqual([
      ["No env files written by the Vercel CLI (.env, .env*.local, .vercel/.env*)", ".env.local"],
    ]);
  });

  it("decision probe: recorded PASS, missing TODO, unreadable FAIL; the env check uses it", () => {
    const mixed = () => JSON.stringify([...ALL_PROD, { key: "PGHOST", targets: ["preview"] }].map((e) => ({ key: e.key, target: e.targets })));
    const ok = (s: string) => !s.endsWith(".next");
    const find = (rows: ReturnType<typeof runDoctor>, name: string) => rows.find((r) => r.check === name)!;
    const none = runDoctor({ ...base, keychainHas: ok, decisions: () => ({}), vercelEnvJson: mixed }, services);
    expect(find(none, "Decision integration-scope (setup:decide)").status).toBe("TODO");
    expect(find(none, "Vercel: Neon integration variables outside Production").status).toBe("FAIL");
    const accepted = runDoctor(
      { ...base, keychainHas: ok, decisions: () => ({ integrationScope: { value: "all-envs-accepted", decidedAt: "2026-12-17T10:00:00.000Z" } }), vercelEnvJson: mixed },
      services,
    );
    expect(find(accepted, "Decision integration-scope (setup:decide)").status).toBe("PASS");
    expect(find(accepted, "Vercel: Neon integration variables outside Production").status).toBe("WARN");
    const broken = runDoctor({ ...base, keychainHas: ok, decisions: () => { throw new Error("decisions.json must have mode 600."); } }, services);
    expect(find(broken, "Decision integration-scope (setup:decide)")).toMatchObject({ status: "FAIL", detail: "decisions.json must have mode 600." });
  });
});

describe("Google sign-in rows (optional, user decision 27/12)", () => {
  const google = googleKeychainServices("gtm-");

  it("missing Google variables or Keychain items only WARN, and name no value", () => {
    const rowsMissing = checkGoogleVercelEnv(ALL_PROD);
    expect(rowsMissing).toMatchObject({ status: "WARN", detail: expect.stringContaining("GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET") });
    const both = [...ALL_PROD, { key: "GOOGLE_CLIENT_ID", targets: ["production"] }, { key: "GOOGLE_CLIENT_SECRET", targets: ["production"] }];
    expect(checkGoogleVercelEnv(both)).toMatchObject({ status: "PASS", detail: expect.stringContaining("only for @gmail.com") });
    expect(checkGoogleVercelEnv([...both, { key: "GOOGLE_ADMIN_SUBS", targets: ["production"] }]).detail).toBe("GOOGLE_ADMIN_SUBS set");
    expect(checkGoogleVercelEnv([...ALL_PROD, { key: "GOOGLE_CLIENT_SECRET", targets: ["preview"] }]).detail).toMatch(/GOOGLE_CLIENT_SECRET/);
    expect(checkGoogleKeychain({ [google.clientId]: true, [google.clientSecret]: false })).toMatchObject({ status: "WARN", detail: `missing ${google.clientSecret}` });
    expect(checkGoogleKeychain({ [google.clientId]: true, [google.clientSecret]: true }).status).toBe("PASS");
  });

  it("the doctor reports both Google rows and still has no FAIL without them", () => {
    const services = keychainServices("gtm-");
    const base: DoctorProbes = {
      ...backupKeys,
      nodeVersion: "v22.23.4",
      fileVault: () => "FileVault is On.",
      prodEnv: () => ({ file: "/x", poolerHost: "a-pooler.b.c", directHost: "a.b.c", database: "neondb", ownerRole: "neondb_owner", url: "https://g.example.com", pgMajor: 17 }),
      keychainHas: (s) => !s.endsWith(".next") && !s.includes("google"),
      keychainDump: () => null,
      vercelVersion: () => VERCEL_CLI_VERSION,
      vercelProjectJson: () => '{"projectId":"p","orgId":"o"}',
      vercelEnvJson: () => JSON.stringify(ALL_PROD.map((e) => ({ key: e.key, target: e.targets }))),
      decisions: () => ({ integrationScope: { value: "production-only", decidedAt: "2026-12-17T10:00:00.000Z" } }),
      envFiles: () => [],
    };
    const rows = runDoctor(base, services, google);
    expect(rows.filter((r) => r.status === "FAIL")).toEqual([]);
    expect(rows.filter((r) => /Google/.test(r.check)).map((r) => r.status)).toEqual(["WARN", "WARN"]);
  });
});

describe("GTM_GOOGLE_ADMIN_SUBS entries (security re-check 27/12)", () => {
  it("dropped entries WARN with a count and never the values; none: no row", () => {
    expect(checkGoogleAdminSubs(undefined)).toBeNull();
    const r = checkGoogleAdminSubs(2)!;
    expect(r).toMatchObject({ status: "WARN", detail: "2 entries are not a Google account id (digits) and are ignored" });
  });

  it("the doctor shows the row when prod.env dropped an entry", () => {
    const rows = runDoctor(
      {
        nodeVersion: "v22.23.4",
        fileVault: () => "FileVault is On.",
        prodEnv: () => ({ file: "/x", poolerHost: "a-pooler.b.c", directHost: "a.b.c", database: "neondb", ownerRole: "neondb_owner", url: "https://g.example.com", pgMajor: 17, googleAdminSubsDropped: 1 }),
        keychainHas: () => true,
        keychainDump: () => null,
        vercelVersion: () => VERCEL_CLI_VERSION,
        vercelProjectJson: () => null,
        vercelEnvJson: () => null,
        decisions: () => ({}),
        envFiles: () => [],
      },
      keychainServices("gtm-"),
    );
    expect(rows.find((r) => r.check.includes("GTM_GOOGLE_ADMIN_SUBS"))).toMatchObject({ status: "WARN" });
  });
});

describe("backup keys pinned (doctor)", () => {
  it("nothing pinned: TODO before prod.env exists, FAIL once it does; PASS when Keychain and trust.ts agree", async () => {
    const { checkBackupPins } = await import("../../scripts/setup/checks");
    const none = { encryptionKeyId: null, cronSignerId: null, macSignerId: null };
    expect(checkBackupPins(none, { encryptionKeyId: null, signerIds: [] }, false).status).toBe("TODO");
    expect(checkBackupPins(none, { encryptionKeyId: null, signerIds: [] }, true).status).toBe("FAIL");
    expect(checkBackupPins({ encryptionKeyId: enc.keyId, cronSignerId: cronK.signerId, macSignerId: macK.signerId }, { encryptionKeyId: enc.keyId, signerIds: [cronK.signerId, macK.signerId] }, true).status).toBe("PASS");
  });
});
