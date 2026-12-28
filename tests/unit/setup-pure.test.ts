// S-7, S-9 and the pure parts of the setup scripts: passwords, the Vercel
// push (argv/stdin), pg error scrubbing, pg_stat_statements handling, evidence
// files and the cron probe.
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync, statSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { buildPoolConfig } from "@/server/db/pool-config";
import { appendEvidence, writeEvidence } from "../../scripts/lib/evidence";
import { cronChecks } from "../../scripts/lib/prod-checks";
import type { ProdEnv } from "../../scripts/lib/prod-env";
import { generatePassword, meetsPolicy } from "../../scripts/setup/password";
import { type Queryable, sanitizePgError, scrubStatementStats } from "../../scripts/setup/roles-core";
import { quoteForSecurity } from "../../scripts/setup/keychain-write";
import {
  type SpawnFn,
  VERCEL_BASE,
  VERCEL_CLI_VERSION,
  addProductionVar,
  buildGoogleVars,
  buildProductionVars,
} from "../../scripts/setup/vercel-env-core";

describe("password.ts (S-9)", () => {
  it("10,000 samples meet the policy: 32 chars, [A-Za-z0-9], no char three times in a row", () => {
    const seen = new Set<string>();
    for (let i = 0; i < 10_000; i++) {
      const p = generatePassword();
      expect(p).toHaveLength(32);
      expect(p).toMatch(/^[A-Za-z0-9]{32}$/);
      expect(p).not.toMatch(/(.)\1\1/);
      seen.add(p);
    }
    expect(seen.size).toBe(10_000);
  });

  it("policy rejects repeats, other characters and wrong lengths", () => {
    expect(meetsPolicy("aaa" + "Bc1".repeat(9) + "Dx")).toBe(false);
    expect(meetsPolicy("Ab1".repeat(10) + "C-")).toBe(false);
    expect(meetsPolicy("Ab1".repeat(10))).toBe(false);
    expect(meetsPolicy("Ab1".repeat(10) + "Cd")).toBe(true);
    expect(generatePassword(48)).toHaveLength(48);
    expect(() => generatePassword(8)).toThrow();
  });
});

describe("vercel-env.ts (S-7)", () => {
  it("Google sign-in: the client ID is config, the client secret a secret", () => {
    expect(buildGoogleVars({ clientId: "1-a.apps.googleusercontent.com", clientSecret: "s".repeat(24) }).map((v) => [v.name, v.type])).toEqual([
      ["GOOGLE_CLIENT_ID", "config"],
      ["GOOGLE_CLIENT_SECRET", "secret"],
    ]);
    expect(buildGoogleVars({ clientId: "1-a.apps.googleusercontent.com", clientSecret: "s".repeat(24), adminSubs: "123456789" }).at(-1)).toEqual({
      name: "GOOGLE_ADMIN_SUBS",
      value: "123456789",
      type: "config",
    });
  });

  const env: ProdEnv = {
    file: "/x/prod.env",
    poolerHost: "ep-a-pooler.c-9.us-east-2.aws.neon.tech",
    directHost: "ep-a.c-9.us-east-2.aws.neon.tech",
    database: "neondb",
    ownerRole: "neondb_owner",
    url: "https://gtm.example.com",
    pgMajor: 17,
  };
  const secrets = {
    appPassword: "MARKappx7Kp2Lm9Rt4Vb8Nc1Zq5Wd3",
    authSecret: "MARKauth9fJ2kL7pQ4rT8vX1zB6nM3cH5gD0",
    cronSecret: "MARKcron4hG7jK2mN9pR5tV8xZ1bC6dF3",
    backupPassword: "MARKbackupQ3wE5rT7yU9iO1pA2sD4",
    backupPublicKey: "MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAfake",
    backupSigningKey: "MC4CAQAwBQYDK2VwBCIEIMARKsigningkeyfake",
    backupAccessKey: "MARKaccesskeyfake0123456789abcdefghijklmn",
  };

  function fakeSpawn(code = 0, stderr = "") {
    const calls: Array<{ cmd: string; args: string[]; stdin: string }> = [];
    const spawnFn: SpawnFn = (cmd, args) => {
      const child = new EventEmitter() as EventEmitter & Record<string, unknown>;
      const call = { cmd, args, stdin: "" };
      calls.push(call);
      const stream = () => Object.assign(new EventEmitter(), {});
      const stdout = stream();
      const stderrStream = stream();
      child.stdout = stdout;
      child.stderr = stderrStream;
      child.stdin = {
        end: (chunk: string) => {
          call.stdin = chunk;
          setImmediate(() => {
            if (stderr) stderrStream.emit("data", stderr);
            child.emit("close", code);
          });
        },
      };
      return child as unknown as ReturnType<SpawnFn>;
    };
    return { spawnFn, calls };
  }

  it("builds the pooled gtm_app URL, two secrets and the config variables", () => {
    const vars = buildProductionVars(env, secrets, { direct: false });
    expect(vars.map((v) => [v.name, v.type])).toEqual([
      ["APP_DATABASE_URL", "secret"],
      ["BETTER_AUTH_SECRET", "secret"],
      ["CRON_SECRET", "secret"],
      ["BETTER_AUTH_URL", "config"],
      ["APP_TIMEZONE", "config"],
      ["ENABLE_EXPERIMENTAL_COREPACK", "config"],
      ["GTM_BACKUP_DATABASE_URL", "secret"],
      ["GTM_BACKUP_PUBLIC_KEY", "config"],
      ["GTM_BACKUP_SIGNING_KEY", "secret"],
      ["BACKUP_ACCESS_KEY", "secret"],
    ]);
    expect(vars.find((v) => v.name === "BACKUP_ACCESS_KEY")!.value).toBe(secrets.backupAccessKey);
    // The backup URL: read-only role, DIRECT host even when the app uses the pooler; pool-config accepts it.
    const bk = new URL(vars.find((v) => v.name === "GTM_BACKUP_DATABASE_URL")!.value);
    expect([bk.username, decodeURIComponent(bk.password), bk.hostname, bk.pathname, bk.searchParams.get("channel_binding")]).toEqual(["gtm_backup", secrets.backupPassword, env.directHost, "/neondb", "require"]);
    expect(buildPoolConfig(bk.toString(), { vercelEnv: "production" }).enableChannelBinding).toBe(true);
    const url = new URL(vars[0]!.value);
    expect([url.username, decodeURIComponent(url.password), url.hostname, url.pathname]).toEqual([
      "gtm_app",
      secrets.appPassword,
      env.poolerHost,
      "/neondb",
    ]);
    expect(url.searchParams.get("channel_binding")).toBe("require");
    // The app's own pool-config accepts this URL in production and turns channel binding on.
    const pool = buildPoolConfig(vars[0]!.value, { vercelEnv: "production" });
    expect(pool.enableChannelBinding).toBe(true);
    expect(pool.ssl).toEqual({ rejectUnauthorized: true });
    expect(vars.find((v) => v.name === "BETTER_AUTH_URL")!.value).toBe("https://gtm.example.com");
    expect(new URL(buildProductionVars(env, secrets, { direct: true })[0]!.value).hostname).toBe(env.directHost);
  });

  it("puts the value on stdin with no newline and never in argv", async () => {
    const { spawnFn, calls } = fakeSpawn();
    for (const v of buildProductionVars(env, secrets, { direct: false })) await addProductionVar(v, spawnFn);
    expect(calls).toHaveLength(10);
    for (const c of calls) {
      expect(c.cmd).toBe("pnpm");
      expect(c.args.slice(0, VERCEL_BASE.length + 2)).toEqual([...VERCEL_BASE, "env", "add"]);
      expect(VERCEL_BASE).toContain("--ignore-workspace");
      void VERCEL_CLI_VERSION;
      const rest = c.args.slice(VERCEL_BASE.length + 3); // after: base, env, add, NAME
      expect(rest).toEqual(["--environment", "production", "--type", rest[3], "--force", "--yes"]);
      expect(c.args.join(" ")).not.toMatch(/MARK|MIIB|MC4C/);
      expect(c.stdin.endsWith("\n")).toBe(false);
    }
    expect(calls[1]!.stdin).toBe(secrets.authSecret);
    expect(calls[2]!.stdin).toBe(secrets.cronSecret);
    const typeOf = (i: number) => calls[i]!.args[VERCEL_BASE.length + 3 + 3];
    expect(typeOf(0)).toBe("secret");
    expect(typeOf(3)).toBe("config");
  });

  it("scrubs the value from a CLI error and refuses newlines", async () => {
    const { spawnFn } = fakeSpawn(1, `Error: bad value ${secrets.authSecret}`);
    const err = await addProductionVar({ name: "BETTER_AUTH_SECRET", value: secrets.authSecret, type: "secret" }, spawnFn).catch((e: Error) => e);
    expect(String(err)).toMatch(/exit 1/);
    expect(String(err)).not.toContain(secrets.authSecret);
    await expect(addProductionVar({ name: "X", value: "a\n", type: "config" }, spawnFn)).rejects.toThrow(/newline/);
  });
});

describe("roles-core helpers", () => {
  it("sanitizePgError keeps code and drops statement text, detail and the secret", () => {
    const secret = "MARKsecretAbc123def456ghi789";
    const pgErr = Object.assign(new Error(`syntax error at or near "'${secret}'"`), {
      code: "42601",
      detail: `PASSWORD '${secret}'`,
      query: `CREATE ROLE x PASSWORD '${secret}'`,
    });
    const e = sanitizePgError(pgErr, secret);
    expect(e.message).toBe("Postgres error 42601: syntax error");
    expect(JSON.stringify({ ...e, m: e.message, s: e.stack })).not.toContain(secret);
    expect(sanitizePgError(new Error(`role says ${secret}`), secret).message).not.toContain(secret);
  });

  function fakeOwner(script: (text: string) => Array<Record<string, unknown>>): Queryable & { texts: string[] } {
    const texts: string[] = [];
    return {
      texts,
      query: async (text: string) => {
        texts.push(text);
        return { rows: script(text) };
      },
    };
  }

  it("pg_stat_statements: absent, clean, reset, and a warning when not permitted", async () => {
    const log: string[] = [];
    expect(await scrubStatementStats(fakeOwner(() => []), (l) => log.push(l))).toBe("absent");
    const clean = fakeOwner((t) => (t.includes("pg_extension") ? [{ schema: "public" }] : [{ n: 0 }]));
    expect(await scrubStatementStats(clean, (l) => log.push(l))).toBe("clean");
    const dirty = fakeOwner((t) => (t.includes("pg_extension") ? [{ schema: "public" }] : [{ n: 2 }]));
    expect(await scrubStatementStats(dirty, (l) => log.push(l))).toBe("reset");
    expect(dirty.texts.at(-1)).toBe('SELECT "public".pg_stat_statements_reset()');
    const denied: Queryable = {
      query: async (t) => {
        if (t.includes("pg_extension")) return { rows: [{ schema: "public" }] };
        throw Object.assign(new Error("permission denied for function pg_stat_statements_reset"), { code: "42501" });
      },
    };
    expect(await scrubStatementStats(denied, (l) => log.push(l))).toBe("warned");
    expect(log.at(-1)).toMatch(/WARNING.*42501.*Neon console/);
  });

  it("quotes words for security -i", () => {
    expect(quoteForSecurity('a"b\\c d')).toBe('"a\\"b\\\\c d"');
    expect(() => quoteForSecurity("a\nb")).toThrow(/newlines/);
  });
});

describe("evidence logs", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "gtm-evidence-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("writes mode-600 files in a mode-700 directory, never in the repo", () => {
    const target = path.join(dir, "ev");
    const f = writeEvidence("gate-m0.11", ["GATE M0.11 PASSED (P-7)"], target);
    expect(path.dirname(f)).toBe(target);
    expect(path.basename(f)).toMatch(/^gate-m0\.11-\d{4}-.*\.log$/);
    expect(statSync(f).mode & 0o777).toBe(0o600);
    expect(statSync(target).mode & 0o777).toBe(0o700);
    const a = appendEvidence("backup", "skipped", target);
    appendEvidence("backup", "ok second", target);
    expect(readFileSync(a, "utf8").trim().split("\n")).toHaveLength(2);
    expect(statSync(a).mode & 0o777).toBe(0o600);
    expect(() => writeEvidence("../escape", [], target)).toThrow();
  });

  it("GTM_EVIDENCE_DIR redirects the default directory", () => {
    const prev = process.env.GTM_EVIDENCE_DIR;
    process.env.GTM_EVIDENCE_DIR = path.join(dir, "env");
    try {
      expect(path.dirname(writeEvidence("doctor", ["x"]))).toBe(path.join(dir, "env"));
    } finally {
      if (prev === undefined) delete process.env.GTM_EVIDENCE_DIR;
      else process.env.GTM_EVIDENCE_DIR = prev;
    }
  });
});

describe("cron probe", () => {
  it("expects 401 without header, 401 with a wrong secret, 200 with the secret", async () => {
    const secret = "c".repeat(48);
    const seen: Array<string | undefined> = [];
    const results = await cronChecks("https://gtm.example.com", secret, async (url, init) => {
      expect(url).toBe("https://gtm.example.com/api/cron/daily");
      seen.push(init.headers.authorization);
      return { status: init.headers.authorization === `Bearer ${secret}` ? 200 : 401 };
    });
    expect(results.every((r) => r.ok)).toBe(true);
    expect(seen[0]).toBeUndefined();
    expect(seen[1]).toMatch(/^Bearer [0-9a-f]{48}$/);
    const broken = await cronChecks("https://gtm.example.com", secret, async () => ({ status: 200 }));
    expect(broken.filter((r) => !r.ok).map((r) => r.detail)).toEqual(["got 200", "got 200"]);
  });
});
