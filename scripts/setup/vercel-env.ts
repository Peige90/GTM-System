// pnpm setup:vercel-env --target production [--direct] (setup plan §3.2 phase 5): push the
// Production variables to the linked Vercel project through the pinned CLI.
//   APP_DATABASE_URL    pooled host (or --direct after a failed gate), role gtm_app, built in memory (secret)
//   BETTER_AUTH_SECRET  Keychain gtm-auth-secret (secret; macOS asks: click Allow, not Always Allow)
//   CRON_SECRET         Keychain gtm-cron-secret (secret)
//   BETTER_AUTH_URL     GTM_PROD_URL; APP_TIMEZONE; ENABLE_EXPERIMENTAL_COREPACK (config)
//   GTM_BACKUP_*        backup role URL (direct host), public key, cron signing key
//   BACKUP_ACCESS_KEY   Keychain gtm-backup-access-key (secret; macOS asks): signs the Mac's backup requests
//   GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET  Keychain gtm-google-client-id / -secret, only when both exist
//                       (pnpm setup:keychain --google; config / secret). Optional: Google sign-in.
//   GOOGLE_ADMIN_SUBS   prod.env GTM_GOOGLE_ADMIN_SUBS, when set (config).
// Values go through stdin only. Needs --target production and you retype the
// database name (GTM_PROD_DATABASE) first. Redeploy production afterwards (phase 7).
import { KEYCHAIN, assertProductionPrefix, googleKeychainServices, keychainHas, keychainPassword } from "../lib/keychain";
import { readDecisions } from "../lib/decisions";
import { loadProdEnv } from "../lib/prod-env";
import { confirmDatabase } from "../lib/prompt";
import { readTargetFlag } from "../lib/target-db";
import { checkGoogleVercelEnv, checkVercelEnv, formatRows, parseVercelEnvList } from "./checks";
import { PRODUCTION_VAR_NAMES, addProductionVar, buildGoogleVars, buildProductionVars, listVercelEnv } from "./vercel-env-core";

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
      backupSigningKey: keychainPassword(KEYCHAIN.backupCronSigningKey),
      backupAccessKey: keychainPassword(KEYCHAIN.backupAccessKey),
    },
    { direct },
  );
  for (const v of vars) {
    await addProductionVar(v);
    console.log(`${v.name}: set in Production (${v.type})`);
  }
  const google = googleKeychainServices();
  if (keychainHas(google.clientId) && keychainHas(google.clientSecret)) {
    for (const v of buildGoogleVars({ clientId: keychainPassword(google.clientId), clientSecret: keychainPassword(google.clientSecret), adminSubs: env.googleAdminSubs })) {
      await addProductionVar(v);
      console.log(`${v.name}: set in Production (${v.type})`);
    }
  } else {
    console.log("GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET: skipped, not in Keychain (optional; SETUP.md, pnpm setup:keychain --google).");
  }
  if (direct) console.log("APP_DATABASE_URL now uses the DIRECT host (gate fallback, plan §3.2).");
  const entries = parseVercelEnvList(await listVercelEnv());
  const rows = [...checkVercelEnv(entries, PRODUCTION_VAR_NAMES, readDecisions()), checkGoogleVercelEnv(entries)];
  for (const line of formatRows(rows)) console.log(line);
  console.log("Next: redeploy production in the Vercel dashboard (Deployments > ... > Redeploy), after the LAST variable change.");
  process.exitCode = rows.some((r) => r.status === "FAIL" || r.status === "TODO") ? 1 : 0;
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : "setup:vercel-env failed.");
  process.exit(1);
});
