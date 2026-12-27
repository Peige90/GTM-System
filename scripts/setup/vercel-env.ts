// pnpm setup:vercel-env --target production [--direct] (setup plan §3.2 phase 5): push the
// Production variables to the linked Vercel project through the pinned CLI.
//   APP_DATABASE_URL    pooled host (or --direct after a failed gate), role gtm_app, built in memory (secret)
//   BETTER_AUTH_SECRET  Keychain gtm-auth-secret (secret; macOS asks: click Allow, not Always Allow)
//   CRON_SECRET         Keychain gtm-cron-secret (secret)
//   BETTER_AUTH_URL     GTM_PROD_URL; APP_TIMEZONE; ENABLE_EXPERIMENTAL_COREPACK (config)
// Values go through stdin only. Needs --target production and you retype the
// database name (GTM_PROD_DATABASE) first. Redeploy production afterwards (phase 7).
import { KEYCHAIN, assertProductionPrefix, keychainPassword } from "../lib/keychain";
import { readDecisions } from "../lib/decisions";
import { loadProdEnv } from "../lib/prod-env";
import { confirmDatabase } from "../lib/prompt";
import { readTargetFlag } from "../lib/target-db";
import { checkVercelEnv, formatRows, parseVercelEnvList } from "./checks";
import { PRODUCTION_VAR_NAMES, addProductionVar, buildProductionVars, listVercelEnv } from "./vercel-env-core";

async function main() {
  if (process.platform !== "darwin") throw new Error("setup:vercel-env runs on the Mac only.");
  const argv = process.argv.slice(2);
  if (readTargetFlag(argv) !== "production") throw new Error("Run with --target production.");
  assertProductionPrefix();
  const direct = argv.includes("--direct");
  const env = loadProdEnv();
  await confirmDatabase(env.database);
  const vars = buildProductionVars(
    env,
    {
      appPassword: keychainPassword(KEYCHAIN.app),
      authSecret: keychainPassword(KEYCHAIN.authSecret),
      cronSecret: keychainPassword(KEYCHAIN.cronSecret),
      backupPassword: keychainPassword(KEYCHAIN.backup),
      backupPublicKey: keychainPassword(KEYCHAIN.backupPublicKey),
    },
    { direct },
  );
  for (const v of vars) {
    await addProductionVar(v);
    console.log(`${v.name}: set in Production (${v.type})`);
  }
  if (direct) console.log("APP_DATABASE_URL now uses the DIRECT host (gate fallback, plan §3.2).");
  const rows = checkVercelEnv(parseVercelEnvList(await listVercelEnv()), PRODUCTION_VAR_NAMES, readDecisions());
  for (const line of formatRows(rows)) console.log(line);
  console.log("Next: redeploy production in the Vercel dashboard (Deployments > ... > Redeploy), after the LAST variable change.");
  process.exitCode = rows.some((r) => r.status === "FAIL" || r.status === "TODO") ? 1 : 0;
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : "setup:vercel-env failed.");
  process.exit(1);
});
