// H1 (review G-R): a failed query must not carry its text, bind values or the
// Postgres detail into any error or log line (Next.js prints uncaught errors).
import { inspect } from "node:util";
import { eq, sql } from "drizzle-orm";
import { Pool } from "pg";
import { afterAll, afterEach, describe, expect, inject, it, vi } from "vitest";
import { findLeaks, MARKERS } from "../support/pii-canary";
import { createDb } from "@/server/db/safe-db";
import { accounts } from "@/server/db/schema";

const pool = new Pool({ connectionString: inject("appUrl"), max: 2 });
const db = createDb(pool);
afterAll(() => pool.end());
afterEach(() => vi.restoreAllMocks());

type Thrown = Error & { code?: string; constraint?: string; table?: string; cause?: unknown };

/** Runs `fn`, prints what it throws the way a server does, and returns the error with everything written meanwhile. */
async function printed(fn: () => Promise<unknown>): Promise<{ error: Thrown; output: string }> {
  let output = "";
  const sink = (...args: unknown[]) => {
    output += args.map((a) => (typeof a === "string" ? a : inspect(a, { depth: 10, showHidden: true }))).join(" ") + "\n";
  };
  for (const m of ["log", "info", "warn", "error", "debug"] as const) vi.spyOn(console, m).mockImplementation(sink);
  vi.spyOn(process.stdout, "write").mockImplementation((s) => (sink(String(s)), true));
  vi.spyOn(process.stderr, "write").mockImplementation((s) => (sink(String(s)), true));
  let error: Thrown | undefined;
  try {
    await fn();
  } catch (e) {
    error = e as Thrown;
    console.error(e);
    sink(`${error.message}\n${error.stack}\n${JSON.stringify(error, Object.getOwnPropertyNames(error))}`);
  } finally {
    vi.restoreAllMocks();
  }
  if (!error) throw new Error("expected the query to fail");
  return { error, output };
}

const row = (key: string) => ({ accountKey: key, company: MARKERS[1], notes: `${MARKERS[0]} ${MARKERS[2]} ${MARKERS[3]}`, seq: 1 });

describe("failed queries never expose values (H1)", () => {
  it("(a) direct query: raw SQL, query builder and relational reads", async () => {
    for (const run of [
      () => db.execute(sql`SELECT 1 / 0 FROM gtm.app_meta WHERE ${MARKERS[2]} <> ${MARKERS[0]}`),
      () => db.execute(sql`SELECT ${MARKERS[2]}::uuid`),
      () => db.select().from(accounts).where(eq(accounts.company, `${MARKERS[2]}\u0000`)),
      () => db.insert(accounts).values({ ...row(MARKERS[0]), status: MARKERS[0] }),
      () => db.query.accounts.findFirst({ where: eq(accounts.company, `${MARKERS[2]}\u0000`) }),
    ]) {
      const { error, output } = await printed(run);
      expect(findLeaks("output", output)).toEqual([]);
      expect(output).not.toContain("params:");
      expect(error.cause).toBeUndefined();
      expect(error.code).toMatch(/^[0-9A-Z]{5}$/);
    }
  });

  it("keeps SQLSTATE and constraint for callers that branch on them", async () => {
    const { error, output } = await printed(() => db.insert(accounts).values({ ...row(MARKERS[0]), status: MARKERS[0] }));
    expect(error).toMatchObject({ code: "23514", constraint: "accounts_status", table: "accounts" });
    const line = output.split("\n").find((l) => l.includes('"event":"db_error"'))!;
    expect(JSON.parse(line)).toMatchObject({ event: "db_error", code: "23514", constraint: "accounts_status", table: "accounts" });
  });

  it("(b) transaction: a failing statement, and a deferred key that fails at COMMIT", async () => {
    const inside = await printed(() => db.transaction((tx) => tx.insert(accounts).values({ ...row(MARKERS[0]), status: MARKERS[0] })));
    expect(findLeaks("output", inside.output)).toEqual([]);
    expect(inside.error.code).toBe("23514");
    // Postgres puts the key value into `detail` of the 23505 raised by COMMIT.
    const atCommit = await printed(() => db.transaction((tx) => tx.insert(accounts).values([row(MARKERS[0]), row(MARKERS[0])])));
    expect(findLeaks("output", atCommit.output)).toEqual([]);
    expect(atCommit.error).toMatchObject({ code: "23505", constraint: "accounts_account_key_key" });
    const nested = await printed(() => db.transaction((tx) => tx.transaction((t2) => t2.execute(sql`SELECT ${MARKERS[2]}::uuid`))));
    expect(findLeaks("output", nested.output)).toEqual([]);
    // Only this test's own rows (marker key / company): other files write gtm.accounts in the shared database meanwhile.
    const left = await db.execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM gtm.accounts WHERE account_key = ${MARKERS[0]} OR company = ${MARKERS[1]}`);
    expect(left.rows[0]!.n).toBe(0);
  });

  it("errors thrown by the caller inside a transaction pass through unchanged", async () => {
    const mine = new Error("domain rule");
    await expect(db.transaction(async () => Promise.reject(mine))).rejects.toBe(mine);
  });
});
