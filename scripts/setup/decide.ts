// pnpm setup:decide integration-scope <production-only|all-envs-accepted>
// Records a user decision in ~/.config/gtm/decisions.json (build plan §3.2).
//   production-only     you scoped the Neon integration to Production in Vercel
//                       (doctor FAILs while its variables still sit in Preview/Development)
//   all-envs-accepted   you keep the integration in every environment and accept that
//                       (doctor WARNs, citing this decision)
// pnpm setup:decide g-pii <RESET-DONE|SCOPED|ACCEPT-RISK>   (G-PII, build plan §3.4; before M7.4)
//                     recorded for the production database of ~/.config/gtm/prod.env (direct host + name)
import { G_PII_CHOICES, INTEGRATION_SCOPES, NEON_CONSOLE_CHECK, decisionsPath, defaultDecisionsPath, recordGPii, recordIntegrationScope } from "../lib/decisions";
import { loadProdEnv } from "../lib/prod-env";

function main() {
  const [topic, value] = process.argv.slice(2);
  if (topic === "g-pii" && value) {
    // The production gate reads only the default file, so the decision goes there.
    const file = defaultDecisionsPath();
    const env = loadProdEnv();
    const d = recordGPii(value, { host: env.directHost, database: env.database }, file);
    console.log(`Recorded g-pii = ${d.gPii!.value} at ${d.gPii!.decidedAt} for database ${d.gPii!.database} in ${file}`);
    console.log(NEON_CONSOLE_CHECK);
    if (d.gPii!.value !== "RESET-DONE") console.log("Under this choice migrate-excel needs gtm_app and gtm_backup rotated within 7 days (pnpm setup:roles --target production --rotate <role>).");
    return;
  }
  if (topic !== "integration-scope" || !value) {
    throw new Error(`Usage: pnpm setup:decide integration-scope <${INTEGRATION_SCOPES.join("|")}> | g-pii <${G_PII_CHOICES.join("|")}>`);
  }
  const file = decisionsPath();
  const d = recordIntegrationScope(value, file);
  console.log(`Recorded integration-scope = ${d.integrationScope!.value} at ${d.integrationScope!.decidedAt} in ${file}`);
  if (d.integrationScope!.value === "production-only") {
    console.log("Apply it in Vercel too: Storage > database > Projects > the GTM project > environments: Production only. Then run pnpm setup:doctor.");
  }
}

try {
  main();
} catch (e: unknown) {
  console.error(e instanceof Error ? e.message : "setup:decide failed.");
  process.exitCode = 1;
}
