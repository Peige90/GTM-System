// pnpm setup:roles --target production [--rotate gtm_app|gtm_backup [--resume]]
// (setup plan §3.2 phase 4). Signs in as the owner role over the direct host
// (TLS verify-full), creates gtm_app / gtm_backup BY SQL with the passwords in
// Keychain, signs in as each, then cleans pg_stat_statements. You retype the
// database name first.
import { Client } from "pg";
import { KEYCHAIN } from "../lib/keychain";
import { confirmDatabase, requireTty } from "../lib/prompt";
import { openTarget, productionPoolConfig, readTargetFlag } from "../lib/target-db";
import { keychainStore } from "./keychain-write";
import { readPrePiiKey, recordRotation } from "../lib/pii-gate";
import { type AppRole, type RolesDeps, ensureRoles, rotateRole, scrubStatementStats } from "./roles-core";

async function main() {
  const argv = process.argv.slice(2);
  if (readTargetFlag(argv) !== "production") throw new Error("Run with --target production.");
  const r = argv.indexOf("--rotate");
  const rotate = r === -1 ? undefined : argv[r + 1];
  if (rotate !== undefined && rotate !== "gtm_app" && rotate !== "gtm_backup") throw new Error("--rotate needs gtm_app or gtm_backup.");
  const resume = argv.includes("--resume");
  if (resume && !rotate) throw new Error("--resume goes with --rotate <role>.");
  requireTty();

  const target = openTarget(argv);
  if (target.kind !== "production") throw new Error("unreachable");
  const env = target.env;
  try {
    await confirmDatabase(target.database);
    const deps: RolesDeps = {
      owner: target.pool,
      store: keychainStore(),
      roles: [
        { role: "gtm_app", service: KEYCHAIN.app },
        { role: "gtm_backup", service: KEYCHAIN.backup },
      ],
      loginTest: async (role: AppRole, password: string) => {
        const client = new Client(productionPoolConfig(env, role, password));
        try {
          await client.connect();
          await client.query("SELECT 1");
        } finally {
          await client.end().catch(() => {});
        }
      },
      log: (line) => console.log(line),
    };
    if (rotate) {
      await rotateRole(deps, deps.roles.find((x) => x.role === rotate)!, { resume });
      // G-PII (ACCEPT-RISK / SCOPED) needs a fresh rotation of both roles (scripts/lib/pii-gate.ts).
      recordRotation(rotate, { host: env.directHost, database: env.database }, readPrePiiKey());
      if (rotate === "gtm_app") {
        console.log("The app cannot sign in until you run: pnpm setup:vercel-env --target production, then redeploy production (SETUP.md phase 5 and 7).");
      }
      if (rotate === "gtm_backup") {
        console.log("The daily backup cannot sign in until you run: pnpm setup:vercel-env --target production, then redeploy production (GTM_BACKUP_DATABASE_URL).");
      }
    } else {
      await ensureRoles(deps);
    }
    await scrubStatementStats(target.pool, deps.log);
    console.log("Next: pnpm check:db --target production --roles-only");
  } finally {
    await target.pool.end();
  }
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : "setup:roles failed.");
  process.exit(1);
});
