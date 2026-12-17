// pnpm setup:decide integration-scope <production-only|all-envs-accepted>
// Records a user decision in ~/.config/gtm/decisions.json (build plan §3.2).
//   production-only     you scoped the Neon integration to Production in Vercel
//                       (doctor FAILs while its variables still sit in Preview/Development)
//   all-envs-accepted   you keep the integration in every environment and accept that
//                       (doctor WARNs, citing this decision)
import { INTEGRATION_SCOPES, decisionsPath, recordIntegrationScope } from "../lib/decisions";

function main() {
  const [topic, value] = process.argv.slice(2);
  if (topic !== "integration-scope" || !value) {
    throw new Error(`Usage: pnpm setup:decide integration-scope <${INTEGRATION_SCOPES.join("|")}>`);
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
