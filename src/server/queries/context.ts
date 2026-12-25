// Read context shared by every query in src/server/queries (PLAN M4, §3.5).
// A ReadCtx can only be built from an `Actor`, and only the guards create an
// Actor, so a page that forgets requireUser()/requireAdmin() does not
// typecheck. `today` is computed once per request in APP_TIMEZONE and passed
// down, so every number on a page and the list it opens agree on the day.
import "server-only";
import { AuthError, type Actor } from "../auth/guards";
import { getDb, type Db } from "../db/client";
import { resolveTimezone, systemClock, today, type Clock, type IsoDate } from "../../domain/time";

export type ReadCtx = {
  readonly actor: Actor;
  readonly db: Db;
  /** Calendar day in `tz`, fixed for the whole request. */
  readonly today: IsoDate;
  readonly tz: string;
};

/** The request's read context. Tests pass their own database and clock. */
export function readCtx(actor: Actor, opts: { db?: Db; clock?: Clock; tz?: string } = {}): ReadCtx {
  const tz = resolveTimezone(opts.tz ?? process.env.APP_TIMEZONE);
  return { actor, db: opts.db ?? getDb(), today: today(opts.clock ?? systemClock, tz), tz };
}

/** Admin-only reads (dataHealth, users) check the role themselves too (PLAN M4). */
export function assertAdmin(ctx: ReadCtx): void {
  if (ctx.actor.role !== "admin") throw new AuthError(403);
}

/** First 8 characters of the user id: enough to correlate logs, never a full identifier (log.ts masks long tokens). */
export function userRef(ctx: ReadCtx): string {
  return ctx.actor.userId.slice(0, 8);
}
