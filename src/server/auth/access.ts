// Pure access decision used by the guards (§3.5). No I/O, unit-tested.
import { accessProblem, type UserRole } from "./policy";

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
  /** Pages redirect to /account/password; actions and routes answer 403. */
  | { kind: "must_change_password" }
  /** Signed in, but not allowed: 403. */
  | { kind: "forbidden" };

export function decideAccess(user: SessionUser | null | undefined, opts: AccessOptions, now: Date): AccessDecision {
  if (!user) return { kind: "unauthenticated" };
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
  return decision.kind === "unauthenticated" || decision.kind === "revoke" ? 401 : 403;
}
