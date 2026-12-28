// S-4: the prod.env loader and the production target refuse bad input.
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { childEnvFor, loadProdEnv, parseProdEnv } from "../../scripts/lib/prod-env";
import { openTarget, productionPoolConfig, readHashKey } from "../../scripts/lib/target-db";
import { confirmAdminEmail, confirmDatabase } from "../../scripts/lib/prompt";

const dir = mkdtempSync(path.join(tmpdir(), "gtm-prodenv-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const GOOD = {
  GTM_PROD_POOLER_HOST: "ep-little-leaf-begnih20-pooler.c-9.us-east-2.aws.neon.tech",
  GTM_PROD_DIRECT_HOST: "ep-little-leaf-begnih20.c-9.us-east-2.aws.neon.tech",
  GTM_PROD_DATABASE: "neondb",
  GTM_PROD_OWNER_ROLE: "neondb_owner",
  GTM_PROD_URL: "https://gtm.example.com",
  GTM_PROD_PG_MAJOR: "17",
};

let n = 0;
function file(values: Record<string, string>, mode = 0o600, prefix = ""): string {
  const f = path.join(dir, `prod-${n++}.env`);
  writeFileSync(f, `# comment\n\n${Object.entries(values).map(([k, v]) => `${prefix}${k}=${v}`).join("\n")}\n`);
  chmodSync(f, mode);
  return f;
}

describe("loadProdEnv", () => {
  it("parses KEY=value, export prefixes, quotes and comments", () => {
    expect(parseProdEnv(`# x\nexport A=1\nB="two"\n  C = 'three'  \n`)).toEqual({ A: "1", B: "two", C: "three" });
    const env = loadProdEnv(file(GOOD, 0o600, "export "));
    expect(env).toMatchObject({
      poolerHost: GOOD.GTM_PROD_POOLER_HOST,
      directHost: GOOD.GTM_PROD_DIRECT_HOST,
      database: "neondb",
      ownerRole: "neondb_owner",
      url: "https://gtm.example.com",
      pgMajor: 17,
    });
  });

  it("refuses a missing file", () => {
    expect(() => loadProdEnv(path.join(dir, "nope.env"))).toThrow(/not found/);
  });

  it("refuses a mode other than 600", () => {
    expect(() => loadProdEnv(file(GOOD, 0o644))).toThrow(/mode 600/);
    expect(() => loadProdEnv(file(GOOD, 0o640))).toThrow(/mode 600/);
  });

  it("refuses missing keys", () => {
    const rest: Record<string, string> = { ...GOOD };
    delete rest.GTM_PROD_URL;
    expect(() => loadProdEnv(file(rest))).toThrow(/missing GTM_PROD_URL/);
  });

  it("refuses a direct host with -pooler and a pooled host without it", () => {
    expect(() => loadProdEnv(file({ ...GOOD, GTM_PROD_DIRECT_HOST: GOOD.GTM_PROD_POOLER_HOST }))).toThrow(/direct host/);
    expect(() => loadProdEnv(file({ ...GOOD, GTM_PROD_POOLER_HOST: GOOD.GTM_PROD_DIRECT_HOST }))).toThrow(/pooled host/);
  });

  it("refuses hosts outside .neon.tech", () => {
    expect(() => loadProdEnv(file({ ...GOOD, GTM_PROD_DIRECT_HOST: "db.example.com" }))).toThrow(/\.neon\.tech/);
    expect(() => loadProdEnv(file({ ...GOOD, GTM_PROD_POOLER_HOST: "ep-x-pooler.neon.tech.evil.com" }))).toThrow(/\.neon\.tech/);
  });

  it("refuses a file owned by another user (checked on the open handle)", () => {
    const f = file(GOOD);
    expect(() => loadProdEnv(f, { uid: (process.getuid?.() ?? 0) + 1 })).toThrow(/must be owned by you/);
    expect(loadProdEnv(f).database).toBe("neondb");
  });

  it("refuses a non-https URL, a URL with a path, odd identifiers and a bad major", () => {
    expect(() => loadProdEnv(file({ ...GOOD, GTM_PROD_URL: "http://gtm.example.com" }))).toThrow(/https origin/);
    expect(() => loadProdEnv(file({ ...GOOD, GTM_PROD_URL: "https://gtm.example.com/app" }))).toThrow(/https origin/);
    expect(() => loadProdEnv(file({ ...GOOD, GTM_PROD_DATABASE: "neon;db" }))).toThrow(/identifier/);
    expect(() => loadProdEnv(file({ ...GOOD, GTM_PROD_PG_MAJOR: "seventeen" }))).toThrow(/major/);
  });

  it("GTM_GOOGLE_ADMIN_SUBS is optional; entries that are not Google account ids are dropped and counted", () => {
    expect(loadProdEnv(file(GOOD))).not.toHaveProperty("googleAdminSubs");
    expect(loadProdEnv(file({ ...GOOD, GTM_GOOGLE_ADMIN_SUBS: "111111111111, 222222222222" }))).toMatchObject({ googleAdminSubs: "111111111111,222222222222" });
    const mixed = loadProdEnv(file({ ...GOOD, GTM_GOOGLE_ADMIN_SUBS: "me@gmail.com, 111111111111,12" }));
    expect(mixed).toMatchObject({ googleAdminSubs: "111111111111", googleAdminSubsDropped: 2 });
  });

  it("GTM_BLOB_STORE_ID is optional; kept as the SDK puts it in hosts (no store_, lowercase); a bad format is refused", () => {
    expect(loadProdEnv(file(GOOD))).not.toHaveProperty("blobStoreId");
    expect(loadProdEnv(file({ ...GOOD, GTM_BLOB_STORE_ID: "store_AbCd1234EfGh" }))).toMatchObject({ blobStoreId: "abcd1234efgh" });
    expect(loadProdEnv(file({ ...GOOD, GTM_BLOB_STORE_ID: "abcd1234efgh" }))).toMatchObject({ blobStoreId: "abcd1234efgh" });
    for (const bad of ["store_", "short", "evil.com", "abcd1234/x", "abcd1234.private"]) expect(() => loadProdEnv(file({ ...GOOD, GTM_BLOB_STORE_ID: bad })), bad).toThrow(/GTM_BLOB_STORE_ID/);
  });

  it("hands children only PATH, HOME and the file path", () => {
    const env = loadProdEnv(file(GOOD));
    const child = childEnvFor(env);
    expect(Object.keys(child).sort()).toEqual(["GTM_PROD_ENV_FILE", "HOME", "PATH"]);
    expect(child.GTM_PROD_ENV_FILE).toBe(env.file);
  });
});

describe("production target", () => {
  const cwd = process.cwd();
  const prefix = process.env.GTM_KEYCHAIN_PREFIX;
  afterEach(() => {
    process.chdir(cwd);
    if (prefix === undefined) delete process.env.GTM_KEYCHAIN_PREFIX;
    else process.env.GTM_KEYCHAIN_PREFIX = prefix;
  });

  it("connects to the direct host as the owner with TLS verify-full and the Keychain password", async () => {
    const asked: string[] = [];
    const t = openTarget(["--target", "production"], {
      prodEnvFile: file(GOOD),
      prefix: "gtm-",
      secret: (s) => {
        asked.push(s);
        return "owner-password-from-keychain";
      },
    });
    try {
      expect(t.kind).toBe("production");
      expect(t.database).toBe("neondb");
      expect(asked).toEqual(["gtm-admin"]);
      const opts = (t.pool as unknown as { options: Record<string, unknown> }).options;
      expect(opts).toMatchObject({
        host: GOOD.GTM_PROD_DIRECT_HOST,
        user: "neondb_owner",
        database: "neondb",
        ssl: { rejectUnauthorized: true, servername: GOOD.GTM_PROD_DIRECT_HOST },
        enableChannelBinding: true,
      });
    } finally {
      await t.pool.end();
    }
  });

  it("refuses a missing Keychain item", () => {
    expect(() =>
      openTarget(["--target", "production"], {
        prodEnvFile: file(GOOD),
        prefix: "gtm-",
        secret: () => {
          throw new Error('No Keychain item "gtm-admin"');
        },
      }),
    ).toThrow(/No Keychain item/);
  });

  it("refuses a non-default Keychain prefix", () => {
    expect(() => openTarget(["--target", "production"], { prodEnvFile: file(GOOD), prefix: "gtm-test-", secret: () => "x" })).toThrow(
      /GTM_KEYCHAIN_PREFIX/,
    );
    process.env.GTM_KEYCHAIN_PREFIX = "gtm-test-";
    expect(() => openTarget(["--target", "production"], { prodEnvFile: file(GOOD), secret: () => "x" })).toThrow(/GTM_KEYCHAIN_PREFIX/);
  });

  it("never reads .env files: GTM_PROD_* in ./.env do not replace a missing prod.env", () => {
    const work = mkdtempSync(path.join(dir, "cwd-"));
    writeFileSync(path.join(work, ".env"), Object.entries(GOOD).map(([k, v]) => `${k}=${v}`).join("\n"));
    writeFileSync(path.join(work, ".env.local"), Object.entries(GOOD).map(([k, v]) => `${k}=${v}`).join("\n"));
    process.chdir(work);
    expect(() =>
      openTarget(["--target", "production"], { prodEnvFile: path.join(work, "missing.env"), prefix: "gtm-", secret: () => "x" }),
    ).toThrow(/not found/);
  });

  it("refuses an unknown target value", () => {
    expect(() => openTarget(["--target", "staging"])).toThrow(/local or production/);
  });

  it("reads the HMAC key from Keychain gtm-auth-secret in production and refuses a short one", () => {
    expect(readHashKey("production", { secret: (s) => (s === "gtm-auth-secret" ? "k".repeat(48) : "") })).toBe("k".repeat(48));
    expect(() => readHashKey("production", { secret: () => "short" })).toThrow(/gtm-auth-secret/);
  });

  it("pool config can target another host with matching SNI", () => {
    const env = loadProdEnv(file(GOOD));
    expect(productionPoolConfig(env, "gtm_app", "p", env.poolerHost)).toMatchObject({
      host: env.poolerHost,
      ssl: { rejectUnauthorized: true, servername: env.poolerHost },
    });
  });
});

describe("confirmDatabase", () => {
  it("passes only when the retyped name matches", async () => {
    await expect(confirmDatabase("neondb", async () => "neondb")).resolves.toBeUndefined();
    await expect(confirmDatabase("neondb", async () => "neondb2")).rejects.toThrow(/does not match/);
    await expect(confirmDatabase("neondb", async () => "")).rejects.toThrow(/does not match/);
  });
});

describe("confirmAdminEmail", () => {
  it("prints the address and passes only when it is retyped (trimmed, any case)", async () => {
    const lines: string[] = [];
    await expect(confirmAdminEmail(" Owner.Synthetic@Gmail.com", async () => "owner.synthetic@GMAIL.com ", (l) => lines.push(l))).resolves.toBeUndefined();
    expect(lines.join("\n")).toContain("owner.synthetic@gmail.com");
  });

  it("refuses a mismatch, such as a typo in the first entry", async () => {
    const quiet = () => {};
    await expect(confirmAdminEmail("owner.synthetlc@gmail.com", async () => "owner.synthetic@gmail.com", quiet)).rejects.toThrow(/do not match. Nothing was changed/);
    await expect(confirmAdminEmail("owner.synthetic@gmail.com", async () => "", quiet)).rejects.toThrow(/do not match/);
  });
});
