// The one way to build a Drizzle handle (review G-R, H1). Drizzle wraps every
// failed query in DrizzleQueryError, whose message and `params` hold the bind
// values (search text, emails, password hashes), and Postgres puts values into
// `message`, `detail` and `where`. Next.js prints uncaught errors, so such an
// error must never leave this module: a failed query is logged as identifiers
// only and rethrown as DbError, which has no query, params, detail or cause.
// Covers reads, writes, relational queries, transactions and savepoints.
// No `server-only`: the Mac scripts use it too.
import { DrizzleQueryError } from "drizzle-orm/errors";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import type { Pool, PoolClient } from "pg";
import { log } from "../log";
import * as schema from "./schema";

export type Db = NodePgDatabase<typeof schema>;

const CODE = /^[A-Za-z0-9_]{1,40}$/;
const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_$]{0,62}$/;
const safe = (v: unknown, shape: RegExp): string | null => (typeof v === "string" && shape.test(v) ? v : null);

/**
 * A failed query, without any value. `code` is the SQLSTATE (23505, 23514, …)
 * or the driver's error code; branch on it, and on `constraint`.
 */
export class DbError extends Error {
  readonly code: string | null;
  readonly constraint: string | null;
  readonly table: string | null;
  readonly routine: string | null;
  constructor(driverError: unknown) {
    const e = (driverError ?? {}) as Record<string, unknown>;
    const code = safe(e.code, CODE);
    super(`Database query failed (${code ?? "no code"}).`);
    this.name = "DbError";
    this.code = code;
    this.constraint = safe(e.constraint, IDENTIFIER);
    this.table = safe(e.table, IDENTIFIER);
    this.routine = safe(e.routine, IDENTIFIER);
  }
}

export function isDbError(e: unknown, code?: string): e is DbError {
  return e instanceof DbError && (code === undefined || e.code === code);
}

/** Logs and replaces a Drizzle query error; anything else (domain errors, redirects) passes through unchanged. */
function toSafe(e: unknown): unknown {
  if (!(e instanceof DrizzleQueryError)) return e;
  const err = new DbError(e.cause);
  log.dbError({ code: err.code, constraint: err.constraint, table: err.table, routine: err.routine });
  return err;
}

type Prepared = { queryWithCache: (...args: unknown[]) => Promise<unknown> };
type Session = {
  prepareQuery: (...args: unknown[]) => Prepared;
  transaction: (run: (tx: { session: Session }) => Promise<unknown>, config?: unknown) => Promise<unknown>;
};
const guarded = new WeakSet<Session>();

/**
 * Every query of a Drizzle session goes through prepareQuery().queryWithCache().
 * A transaction on a pool runs on a session of its own, which is guarded before
 * the caller's function runs, so its statements and its COMMIT are covered.
 */
function guard(session: Session): void {
  if (guarded.has(session)) return;
  guarded.add(session);
  const prepareQuery = session.prepareQuery.bind(session);
  session.prepareQuery = (...args) => {
    const prepared = prepareQuery(...args);
    const run = prepared.queryWithCache.bind(prepared);
    prepared.queryWithCache = async (...q) => {
      try {
        return await run(...q);
      } catch (e) {
        throw toSafe(e);
      }
    };
    return prepared;
  };
  const transaction = session.transaction.bind(session);
  session.transaction = async (run, config) => {
    try {
      return await transaction(async (tx) => {
        guard(tx.session);
        return run(tx);
      }, config);
    } catch (e) {
      // BEGIN itself fails before the inner session is guarded.
      throw toSafe(e);
    }
  };
}

export function createDb(client: Pool | PoolClient): Db {
  const db = drizzle(client as Pool, { schema });
  guard((db as unknown as { session: Session }).session);
  return db;
}
