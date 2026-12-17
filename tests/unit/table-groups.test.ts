// Every gtm table is classified for restore (PLAN §3.3, docs/operations.md §1),
// and the business-restore TRUNCATE is explicit, CASCADE-free and access-safe.
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import * as schema from "@/server/db/schema";
import { ACCESS_TABLES, BUSINESS_TABLES, META_TABLE } from "@/server/db/table-groups";
import { businessRestorePlan } from "../../scripts/lib/restore-sql";

const gtmTables = (Object.values(schema) as unknown[])
  .filter((v): v is PgTable => v instanceof PgTable)
  .map((t) => getTableConfig(t))
  .filter((c) => c.schema === "gtm")
  .map((c) => c.name)
  .sort();

describe("table groups", () => {
  it("every gtm table is in exactly one group", () => {
    const classified = [...BUSINESS_TABLES, ...ACCESS_TABLES, META_TABLE];
    expect(new Set(classified).size).toBe(classified.length);
    expect([...classified].sort()).toEqual(gtmTables);
  });

  it("refuses to plan a business restore while no business table exists", () => {
    expect(BUSINESS_TABLES).toEqual([]);
    expect(() => businessRestorePlan()).toThrow(/No business tables exist yet/);
  });

  it("lists every business table explicitly, without CASCADE, and rejects access tables", () => {
    const plan = businessRestorePlan(["accounts", "prospects", "deals"]);
    expect(plan.truncate).toBe("TRUNCATE gtm.accounts, gtm.prospects, gtm.deals RESTRICT;");
    expect(plan.truncate).not.toMatch(/CASCADE/i);
    expect(plan.pgRestoreTableArgs).toEqual(["--table=accounts", "--table=prospects", "--table=deals"]);
    for (const t of [...ACCESS_TABLES, META_TABLE]) expect(() => businessRestorePlan(["accounts", t])).toThrow(/not a business table/);
    expect(() => businessRestorePlan(["accounts; DROP"])).toThrow(/invalid/);
  });
});
