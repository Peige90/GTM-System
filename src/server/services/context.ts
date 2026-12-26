// Service context and the business write lock (PLAN M3b, Principle 1).
// Every business write in src/server/services runs inside `withWriteLock`: one
// transaction that takes pg_advisory_xact_lock(GTM_WRITE_LOCK) (transaction
// scope only: the app runs behind a transaction-mode pooler, §3.2) and raises
// app_meta.data_version by one. Exceptions (no lock, no version): preferences,
// users, campaigns, goals and the operational metadata of import_batches.
// Services check `ctx.actor.role === 'admin'` themselves (second layer after
// adminAction(), and the layer MCP will rely on in Phase 2; P-4).
// No `server-only`: migrate-excel (a Mac script) applies ChangeSets through here.
import { sql, type SQL } from "drizzle-orm";
import { DomainError } from "../../domain/errors";
import { actors, type ActorString, SourceLabel, sourceLabels } from "../../domain/timeline";
import { DEFAULT_TIMEZONE, resolveTimezone, systemClock, today, type Clock, type IsoDate } from "../../domain/time";
import { isDbError, type Db } from "../db/safe-db";

export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
export type DbOrTx = Db | Tx;

/** Who calls a service. `aiClient` is Phase 2 (MCP): the timeline actor becomes `ai:<client>`. */
export type ServiceActor = { readonly userId: string; readonly role: "admin" | "viewer"; readonly aiClient?: string };

export type ServiceCtx = {
  readonly actor: ServiceActor;
  readonly db: Db;
  /** Source label of manual writes (`Manual`, or `AI: <client>` in Phase 2). */
  readonly sourceLabel?: string;
  readonly clock?: Clock;
  /** APP_TIMEZONE. */
  readonly tz?: string;
};

/** Advisory lock key of every business write (any constant bigint; one per database). */
export const GTM_WRITE_LOCK = 0x67746d01;

/** P-4 second layer: business writes, imports, reviews, users, campaigns and goals are admin-only. */
export function assertAdmin(ctx: ServiceCtx): void {
  if (ctx.actor.role !== "admin") throw new DomainError("FORBIDDEN", "Only an admin can do this.");
}

export function actorOf(ctx: ServiceCtx): ActorString {
  return ctx.actor.aiClient ? actors.ai(ctx.actor.aiClient) : actors.user(ctx.actor.userId);
}

export function sourceOf(ctx: ServiceCtx): string {
  return SourceLabel.parse(ctx.sourceLabel ?? (ctx.actor.aiClient ? sourceLabels.ai(ctx.actor.aiClient) : sourceLabels.manual));
}

export function tzOf(ctx: ServiceCtx): string {
  return resolveTimezone(ctx.tz ?? process.env.APP_TIMEZONE ?? DEFAULT_TIMEZONE);
}

export function todayOf(ctx: ServiceCtx): IsoDate {
  return today(ctx.clock ?? systemClock, tzOf(ctx));
}

export function nowOf(ctx: ServiceCtx): Date {
  return (ctx.clock ?? systemClock).now();
}

/** `$n::uuid[]` / `$n::text[]` (a plain array in a drizzle template would expand to a row of parameters). */
export const uuidArray = (ids: Iterable<string>): SQL => sql`${sql.param([...ids])}::uuid[]`;
export const textArray = (values: Iterable<string>): SQL => sql`${sql.param([...values])}::text[]`;
/** A JSON bind parameter for jsonb_to_recordset (one statement for many rows). */
export const jsonParam = (v: unknown): SQL => sql`${JSON.stringify(v)}::jsonb`;

/** Runs queries one after another: one connection never has two queries in flight (pg deprecates it). */
export async function inSequence<const T extends readonly (() => Promise<unknown>)[]>(fns: T): Promise<{ -readonly [K in keyof T]: Awaited<ReturnType<T[K]>> }> {
  const out: unknown[] = [];
  for (const fn of fns) out.push(await fn());
  return out as { -readonly [K in keyof T]: Awaited<ReturnType<T[K]>> };
}

export async function readDataVersion(db: DbOrTx): Promise<number> {
  const { rows } = await db.execute<{ v: string }>(sql`SELECT data_version::text AS v FROM gtm.app_meta WHERE id = 1`);
  return Number(rows[0]!.v);
}

/** Returned by a write-lock body that turned out to write nothing: the transaction commits without raising data_version. */
export class NoWrite<T> {
  constructor(readonly value: T) {}
}

/**
 * One business write: a READ COMMITTED transaction holding the write lock. The
 * body gets the transaction and the current data_version (read under the lock);
 * when it returns, data_version is raised by one in the same transaction, unless
 * it returned `NoWrite` (nothing written: step 1 of D13, an unchanged value). A
 * deferred key collision at COMMIT (23505 on account_key / prospect_key) becomes
 * DUPLICATE_KEY; every other error propagates unchanged (and rolls back).
 */
export async function withWriteLock<T>(ctx: ServiceCtx, fn: (tx: Tx, dataVersion: number) => Promise<T | NoWrite<T>>): Promise<T> {
  assertAdmin(ctx);
  try {
    return await ctx.db.transaction(
      async (tx) => {
        await tx.execute(sql`SELECT pg_advisory_xact_lock(${GTM_WRITE_LOCK})`);
        const out = await fn(tx, await readDataVersion(tx));
        if (out instanceof NoWrite) return out.value;
        await tx.execute(sql`UPDATE gtm.app_meta SET data_version = data_version + 1 WHERE id = 1`);
        return out;
      },
      { isolationLevel: "read committed" },
    );
  } catch (e) {
    throw keyCollision(e);
  }
}

/** 23505 on a natural key (deferred, so raised at COMMIT) → DUPLICATE_KEY without any value. */
export function keyCollision(e: unknown): unknown {
  if (isDbError(e, "23505") && (e.constraint === "accounts_account_key_key" || e.constraint === "prospects_prospect_key_key")) {
    return new DomainError("DUPLICATE_KEY", "Two records would share a key.", { constraint: e.constraint });
  }
  return e;
}
