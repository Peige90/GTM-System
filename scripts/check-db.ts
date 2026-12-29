// pnpm check:db — P-6 catalog checks, read-only (plan P-6, setup plan §3.3).
//   pnpm check:db                                   local / CI: GTM_LOCAL_DATABASE_URL (owner, localhost)
//   pnpm check:db --target production               full P-6 + login test of gtm_app / gtm_backup
//   pnpm check:db --target production --roles-only  after setup:roles (phase 4)
//   pnpm check:db --target production --cron        GTM_PROD_URL/api/cron/daily: 401, 401, 200
//   pnpm check:db --target production --hmac-canary <email>
//   pnpm check:db --target production --pre-pii      G-PII (build plan §3.4, G6): P-6 + forensic comparison
//                                                   with a freshly migrated baseline (scripts/lib/pre-pii.ts);
//                                                   PASS ⇒ signed ~/.config/gtm/pre-pii-pass.json (60 min),
//                                                   FAIL ⇒ any earlier PASS record is removed
// Every database statement runs inside a READ ONLY transaction that is rolled back.
import { Client, type PoolClient } from "pg";
import { type CheckResult, type Sql, catalogChecks, failed, formatResults, roleChecks } from "./lib/db-checks";
import { writeEvidence } from "./lib/evidence";
import { KEYCHAIN, assertProductionPrefix, keychainPassword } from "./lib/keychain";
import { loadProdEnv, type ProdEnv } from "./lib/prod-env";
import { cleanBaseline } from "./lib/clean-baseline";
import { removePrePiiPass, readPrePiiKey, writePrePiiPass } from "./lib/pii-gate";
import { NEON_PLATFORM_OBJECTS, NEON_SYSTEM_ROLES, SYSTEM_DATABASES, databaseNames, fingerprint, forensicChecks, walLevelReport } from "./lib/pre-pii";
import { cronChecks, hmacCanaryCheck } from "./lib/prod-checks";
import { openTarget, productionPoolConfig, readHashKey, readTargetFlag } from "./lib/target-db";

function flagValue(argv: string[], flag: string): string | undefined {
  const i = argv.indexOf(flag);
  if (i === -1) return undefined;
  const v = argv[i + 1];
  if (!v || v.startsWith("--")) throw new Error(`${flag} needs a value.`);
  return v;
}

async function readOnly<T>(client: PoolClient, fn: (sql: Sql) => Promise<T>): Promise<T> {
  await client.query("BEGIN TRANSACTION READ ONLY");
  try {
    return await fn(async (text, params) => (await client.query(text, params)).rows);
  } finally {
    await client.query("ROLLBACK");
  }
}

/** Each app role signs in with its Keychain password (direct host, TLS verify-full). */
async function loginChecks(env: ProdEnv): Promise<CheckResult[]> {
  const results: CheckResult[] = [];
  for (const [role, service] of [["gtm_app", KEYCHAIN.app], ["gtm_backup", KEYCHAIN.backup]] as const) {
    const name = `${role} signs in with its Keychain password`;
    const client = new Client(productionPoolConfig(env, role, keychainPassword(service)));
    try {
      await client.connect();
      await client.query("SELECT 1");
      results.push({ name, ok: true });
    } catch (err) {
      results.push({ name, ok: false, detail: (err as { code?: string }).code ?? "connection failed" });
    } finally {
      await client.end().catch(() => {});
    }
  }
  return results;
}

async function main() {
  const argv = process.argv.slice(2);
  const production = readTargetFlag(argv) === "production";
  const canaryEmail = flagValue(argv, "--hmac-canary");
  const prePii = argv.includes("--pre-pii");
  const modes = [argv.includes("--roles-only"), argv.includes("--cron"), canaryEmail !== undefined, prePii].filter(Boolean).length;
  if (modes > 1) throw new Error("Use one of --roles-only, --cron, --hmac-canary, --pre-pii at a time.");
  if (!production && (argv.includes("--cron") || canaryEmail)) throw new Error("--cron and --hmac-canary need --target production.");
  if (production) assertProductionPrefix();
  // An earlier PASS never survives a new --pre-pii run: only a run that passes writes the record again.
  if (production && prePii) removePrePiiPass();

  let results: CheckResult[];
  if (argv.includes("--cron")) {
    const env = loadProdEnv();
    results = await cronChecks(env.url, keychainPassword(KEYCHAIN.cronSecret));
  } else {
    // The baseline is built first, so the production connection is not held open meanwhile.
    const baseline = prePii ? await cleanBaseline() : undefined;
    const target = openTarget(argv);
    try {
      const client = await target.pool.connect();
      try {
        if (canaryEmail !== undefined) {
          const key = readHashKey("production");
          results = [await readOnly(client, (sql) => hmacCanaryCheck(sql, canaryEmail, key))];
        } else if (argv.includes("--roles-only")) {
          results = await readOnly(client, roleChecks);
        } else if (baseline) {
          const ownerRole = (await client.query<{ u: string }>("SELECT current_user AS u")).rows[0]!.u;
          results = await readOnly(client, (sql) => catalogChecks(sql, { ownerRole, expectEnvironment: production ? "production" : undefined }));
          const fp = await readOnly(client, (sql) => fingerprint(sql, { ignoreRoles: production ? NEON_SYSTEM_ROLES : [] }));
          const present = await readOnly(client, databaseNames);
          results.push(...forensicChecks(fp, baseline, { present, allowed: [target.database, ...SYSTEM_DATABASES] }, production ? NEON_PLATFORM_OBJECTS : {}), await readOnly(client, walLevelReport));
        } else {
          const ownerRole = (await client.query<{ u: string }>("SELECT current_user AS u")).rows[0]!.u;
          results = await readOnly(client, (sql) =>
            catalogChecks(sql, { ownerRole, expectEnvironment: production ? "production" : undefined }),
          );
        }
      } finally {
        client.release();
      }
      if (target.kind === "production" && canaryEmail === undefined) results.push(...(await loginChecks(target.env)));
      if (target.kind === "production" && prePii) {
        // host in exactly the form the gate compares (scripts/migrate-excel.ts: target.env.directHost).
        if (failed(results).length) {
          results.push({ name: "pre-pii PASS record", ok: false, detail: "not written (the earlier record was removed at start)" });
        } else {
          const pass = writePrePiiPass({ host: target.env.directHost, database: target.database }, readPrePiiKey());
          results.push({ name: "pre-pii PASS record (signed, valid 60 minutes)", ok: true, detail: `${pass.database} at ${pass.at}` });
        }
      }
    } finally {
      await target.pool.end();
    }
  }

  const lines = formatResults(results);
  const bad = failed(results);
  lines.push(bad.length ? `check-db FAILED (${bad.length} of ${results.length})` : `check-db PASSED (${results.length} checks)`);
  for (const line of lines) console.log(line);
  if (production) console.log(`Evidence saved to ${writeEvidence("check-db", [`args: ${argv.filter((a) => a !== canaryEmail).join(" ")}`, ...lines])}`);
  process.exitCode = bad.length ? 1 : 0;
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : "check-db failed");
  process.exitCode = 1;
});
