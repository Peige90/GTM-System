// Statements for a business-data restore into production (docs/operations.md §1.1).
// The TRUNCATE lists every business table explicitly and has no CASCADE, so
// Postgres refuses it if a business table that references (or is referenced by)
// another one is missing from the list, and access tables can never be emptied.
import { ACCESS_TABLES, BUSINESS_TABLES, META_TABLE } from "../../src/server/db/table-groups";

const IDENT = /^[a-z_][a-z0-9_]*$/;

export function businessRestorePlan(tables: readonly string[] = BUSINESS_TABLES): { truncate: string; pgRestoreTableArgs: string[] } {
  if (tables.length === 0) {
    throw new Error("No business tables exist yet (they arrive in M1-M3): there is no business data to restore.");
  }
  for (const t of tables) {
    if (!IDENT.test(t)) throw new Error(`invalid table name: ${t}`);
    if (ACCESS_TABLES.includes(t) || t === META_TABLE) throw new Error(`${t} is not a business table.`);
  }
  return {
    truncate: `TRUNCATE ${tables.map((t) => `gtm.${t}`).join(", ")} RESTRICT;`,
    pgRestoreTableArgs: tables.map((t) => `--table=${t}`),
  };
}
