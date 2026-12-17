import "server-only";
import { AuthError, requireAdminForAction, requireUserForAction, type Actor, type GuardOptions } from "../auth/guards";

export type ActionResult<T> = { ok: true; data: T } | { ok: false; status: 400 | 401 | 403; error: string };

/** Errors an action body may throw to return a 400 with a user-facing message. */
export class ActionInputError extends Error {}

function failure(e: unknown): ActionResult<never> {
  if (e instanceof AuthError) {
    return { ok: false, status: e.status, error: e.status === 401 ? "Please sign in again." : "Not allowed." };
  }
  if (e instanceof ActionInputError) return { ok: false, status: 400, error: e.message };
  // redirect()/notFound() and real failures propagate.
  throw e;
}

/**
 * Every Server Action is declared through `userAction` (reads, own settings,
 * password change) or `adminAction` (everything else). The guard runs before
 * the body, so the body always receives a real `Actor`.
 */
export function userAction<A extends unknown[], T>(
  body: (actor: Actor, ...args: A) => Promise<T>,
  opts: GuardOptions = {},
): (...args: A) => Promise<ActionResult<T>> {
  return async (...args: A) => {
    try {
      const actor = await requireUserForAction(opts);
      return { ok: true, data: await body(actor, ...args) };
    } catch (e) {
      return failure(e);
    }
  };
}

export function adminAction<A extends unknown[], T>(
  body: (actor: Actor, ...args: A) => Promise<T>,
): (...args: A) => Promise<ActionResult<T>> {
  return async (...args: A) => {
    try {
      const actor = await requireAdminForAction();
      return { ok: true, data: await body(actor, ...args) };
    } catch (e) {
      return failure(e);
    }
  };
}
