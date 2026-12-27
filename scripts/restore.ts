// pnpm restore <file.gtmbak> [--scratch | --target local | --target production] [--business-only] [--signer mac|cron]
// Decrypts with the Keychain private key (macOS asks), checks the backup whole, restores into
// an EMPTY database (scripts/lib/backup-restore.ts: same migrations, FK order, one transaction,
// every table re-checked against the manifest before COMMIT), then check-invariants and P-6.
//   --scratch (default)    a new temporary Postgres on this Mac, removed afterwards: the restore
//                          test of AC-19 / P-11. Nothing else is touched.
//   --target local         GTM_LOCAL_DATABASE_URL (localhost), must be empty.
//   --target production    rebuild (docs/operations.md §1.4): the production database must be
//                          empty; you retype its name. Then pnpm post-rebuild and pnpm check:db.
//   --business-only        (with --target) the running database: only the business tables are
//                          emptied and reloaded, users/sessions/audit stay (operations.md §1.1–1.3;
//                          pause the project first), data_version raised.
//   --signer mac|cron      accept only files signed by that writer (after a Vercel/Blob incident:
//                          --signer mac, or files pulled before the incident; docs/operations.md §1.5).
// The signer and the signed time are printed before anything is written or confirmed.
// Output: counts and check names only.
import { Pool } from "pg";
import { catalogChecks, failed, formatResults } from "./lib/db-checks";
import { describeBackup, openBackupFile } from "./lib/backup-files";
import { restoreBackup } from "./lib/backup-restore";
import { scratchCluster } from "./lib/clean-baseline";
import { invariantReport } from "./lib/invariants";
import { KEYCHAIN, keychainPassword } from "./lib/keychain";
import { confirmDatabase } from "./lib/prompt";
import { openTarget, readTargetFlag } from "./lib/target-db";
import { createDb } from "../src/server/db/safe-db";

async function verifyRestored(pool: Pool): Promise<boolean> {
  const inv = await invariantReport(createDb(pool));
  const bad = Object.entries(inv.failures).filter(([, n]) => n > 0);
  console.log(inv.ok ? "check-invariants: 0 problems" : `check-invariants FAILED: ${bad.map(([k, n]) => `${k} ${n}`).join(", ")}`);
  const ownerRole = (await pool.query<{ u: string }>("SELECT current_user AS u")).rows[0]!.u;
  const p6 = await catalogChecks(async (t, p) => (await pool.query(t, p)).rows, { ownerRole });
  for (const l of formatResults(failed(p6))) console.log(l);
  console.log(failed(p6).length ? `P-6 FAILED (${failed(p6).length})` : `P-6 PASSED (${p6.length} checks)`);
  return inv.ok && !failed(p6).length;
}

async function main(): Promise<number> {
  const file = process.argv[2];
  if (!file || !file.endsWith(".gtmbak")) throw new Error("Usage: pnpm restore <file.gtmbak> [--scratch | --target local | --target production]");
  const argv = process.argv.slice(3);
  const si = argv.indexOf("--signer");
  const signerArg = si === -1 ? undefined : argv[si + 1];
  if (signerArg !== undefined && signerArg !== "mac" && signerArg !== "cron") throw new Error("--signer needs mac or cron.");
  const { backup, signer, createdAt } = openBackupFile(file, keychainPassword(KEYCHAIN.backupPrivateKey), { signer: signerArg });
  console.log(`Signed by ${signer} at ${createdAt}.`);
  console.log(`Backup is whole: ${describeBackup(backup)}`);

  if (!argv.includes("--target")) {
    if (argv.includes("--business-only")) throw new Error("--business-only needs --target local or --target production.");
    const cluster = await scratchCluster();
    const pool = new Pool({ connectionString: cluster.ownerUrl, max: 2 });
    try {
      const r = await restoreBackup(pool, backup, { environment: "test" });
      console.log(`Restored into a temporary database: ${r.tables} tables, ${r.rows} rows, every table equal to the backup.`);
      return (await verifyRestored(pool)) ? 0 : 1;
    } finally {
      await pool.end();
      await cluster.stop();
      console.log("Temporary database removed.");
    }
  }
  const target = openTarget(argv);
  try {
    if (target.kind === "production") await confirmDatabase(target.database);
    const businessOnly = argv.includes("--business-only");
    const r = await restoreBackup(target.pool, backup, { environment: readTargetFlag(argv) === "production" ? "production" : "local", businessOnly });
    console.log(`Restored ${r.tables} ${businessOnly ? "business " : ""}tables, ${r.rows} rows, every one equal to the backup; data_version ${r.dataVersion}.`);
    const ok = await verifyRestored(target.pool);
    if (target.kind === "production" && businessOnly) console.log("Next: pnpm check:db --target production, then resume the project (docs/operations.md §1.1).");
    else if (target.kind === "production") console.log("Next: pnpm post-rebuild --target production --keep <your admin email>, then pnpm check:db --target production (docs/operations.md §1.4).");
    return ok ? 0 : 1;
  } finally {
    await target.pool.end();
  }
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (err: unknown) => {
    console.error(`Restore FAILED: ${err instanceof Error ? err.message.split("\n")[0] : "unknown error"}`);
    process.exitCode = 1;
  },
);
