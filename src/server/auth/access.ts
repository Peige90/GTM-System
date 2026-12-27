// Pure access decision used by the guards (§3.5). No I/O, unit-tested.
import { MAX_SESSION_AGE_MS, accessProblem, type UserRole } from "./policy";

export type SessionUser = {
  id: string;
  name: string;
  email: string;
  role: string | null | undefined;
  status: string;
  banned: boolean | null | undefined;
  mustChangePassword: boolean;
  tempPasswordExpiresAt: Date | string | null | undefined;
};

export type AccessOptions = {
  /** Only admins pass. */
  admin?: boolean;
  /** Let a user who must change their password through (the change-password page and action). */
  allowPasswordChange?: boolean;
};

export type AccessDecision =
  | { kind: "ok"; role: UserRole }
  /** No session: 401 (pages redirect to /login). */
  | { kind: "unauthenticated" }
  /** Session exists but the user may not hold one: revoke it, then 401. */
  | { kind: "revoke" }
  /** This session is older than MAX_SESSION_AGE_MS, however often it was extended: delete it, then 401. */
  | { kind: "session_too_old" }
  /** Pages redirect to /account/password; actions and routes answer 403. */
  | { kind: "must_change_password" }
  /** Signed in, but not allowed: 403. */
  | { kind: "forbidden" };

/** The session row the request uses (absolute lifetime check). */
export type SessionInfo = { id: string; createdAt: Date | string };

export function decideAccess(user: SessionUser | null | undefined, opts: AccessOptions, now: Date, session?: SessionInfo | null): AccessDecision {
  if (!user) return { kind: "unauthenticated" };
  if (session) {
    const created = new Date(session.createdAt).getTime();
    // An unparseable creation time counts as too old (fail closed).
    if (!(now.getTime() - created <= MAX_SESSION_AGE_MS)) return { kind: "session_too_old" };
  }
  const problem = accessProblem(
    {
      status: user.status,
      banned: user.banned ?? false,
      mustChangePassword: user.mustChangePassword,
      tempPasswordExpiresAt: user.tempPasswordExpiresAt ?? null,
    },
    now,
  );
  if (problem) return { kind: "revoke" };
  if (user.role !== "admin" && user.role !== "viewer") return { kind: "revoke" };
  if (user.mustChangePassword && !opts.allowPasswordChange) return { kind: "must_change_password" };
  if (opts.admin && user.role !== "admin") return { kind: "forbidden" };
  return { kind: "ok", role: user.role };
}

/** HTTP status for a non-ok decision when the caller is an action or route. */
export function decisionStatus(decision: Exclude<AccessDecision, { kind: "ok" }>): 401 | 403 {
  return decision.kind === "unauthenticated" || decision.kind === "revoke" || decision.kind === "session_too_old" ? 401 : 403;
}
