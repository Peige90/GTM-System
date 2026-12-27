import "server-only";
import { io } from "next/cache";
import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { cache } from "react";
import { getDb } from "../db/client";
import { decisionStatus, type AccessOptions, type SessionUser } from "./access";
import { applyAccess } from "./apply-access";
import { getAuth } from "./auth";
import type { UserRole } from "./policy";

declare const actorBrand: unique symbol;

/**
 * The signed-in caller. Only the guards in this module create one, so any
 * function that takes an `Actor` cannot be reached without a guard call.
 */
export type Actor = {
  readonly userId: string;
  /** The Better Auth session this request is using. */
  readonly sessionId: string;
  readonly role: UserRole;
  readonly name: string;
  readonly email: string;
  readonly mustChangePassword: boolean;
  readonly [actorBrand]: true;
};

/** Thrown by guards in action/route mode; `userAction`/`adminAction` and `routeGuard` turn it into a response. */
export class AuthError extends Error {
  constructor(readonly status: 401 | 403) {
    super(status === 401 ? "Unauthorized" : "Forbidden");
    this.name = "AuthError";
  }
}

type Mode = "page" | "action";

/** One Better Auth session lookup per request. */
const loadSession = cache(async () => {
  // Read the request first: during prerendering this is where rendering stops.
  const requestHeaders = await headers();
  return getAuth().api.getSession({ headers: requestHeaders });
});

function makeActor(user: SessionUser, sessionId: string, role: UserRole): Actor {
  return Object.freeze({
    userId: user.id,
    sessionId,
    role,
    name: user.name,
    email: user.email,
    mustChangePassword: user.mustChangePassword,
  }) as Actor;
}

async function enforce(opts: AccessOptions, mode: Mode): Promise<Actor> {
  const session = await loadSession();
  const user = (session?.user ?? null) as SessionUser | null;
  // With partialPrefetching, headers() can resolve while a link is being
  // prefetched; the access check reads the clock, so it waits for the request.
  await io();
  const decision = await applyAccess(getDb(), user, opts, new Date(), session?.session ?? null);
  if (decision.kind === "ok") return makeActor(user as SessionUser, session!.session.id, decision.role);
  if (mode === "action") throw new AuthError(decisionStatus(decision));
  if (decision.kind === "must_change_password") redirect("/account/password");
  if (decision.kind === "forbidden") notFound();
  redirect("/login");
}

export type GuardOptions = { allowPasswordChange?: boolean };

/** Pages: redirect to /login (no or invalid session) or /account/password. */
export function requireUser(opts: GuardOptions = {}): Promise<Actor> {
  return enforce({ allowPasswordChange: opts.allowPasswordChange }, "page");
}

/** Pages: like `requireUser`, and non-admins get a 404. */
export function requireAdmin(): Promise<Actor> {
  return enforce({ admin: true }, "page");
}

/** Actions and route handlers: throws `AuthError` (401/403) instead of redirecting. */
export function requireUserForAction(opts: GuardOptions = {}): Promise<Actor> {
  return enforce({ allowPasswordChange: opts.allowPasswordChange }, "action");
}

export function requireAdminForAction(): Promise<Actor> {
  return enforce({ admin: true }, "action");
}

/** Route handlers: call on the first line; returns the actor or a 401/403 response. */
export async function routeGuard(opts: { admin?: boolean } = {}): Promise<Actor | Response> {
  try {
    return opts.admin ? await requireAdminForAction() : await requireUserForAction();
  } catch (e) {
    if (e instanceof AuthError) return new Response(null, { status: e.status });
    throw e;
  }
}
