// pnpm restore:business-sql — prints the TRUNCATE statement and the pg_restore
// --table arguments for a business-data restore (docs/operations.md §1.1),
// generated from src/server/db/table-groups.ts. Connects to nothing.
import { businessRestorePlan } from "./lib/restore-sql";

try {
  const plan = businessRestorePlan();
  console.log("-- Run as the owner role, inside the restore window (project paused):");
  console.log(plan.truncate);
  console.log("-- pg_restore arguments (with --data-only --schema=gtm --single-transaction):");
  console.log(plan.pgRestoreTableArgs.join(" "));
} catch (e: unknown) {
  console.error(e instanceof Error ? e.message : "failed");
  process.exitCode = 1;
}
