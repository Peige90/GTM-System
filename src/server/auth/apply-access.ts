// The I/O half of the guard: decide, and revoke every session of a user who
// may no longer hold one. Kept free of next/* imports so it is tested against
// a real database.
import { and, eq } from "drizzle-orm";
import type { Db } from "../db/client";
import { auth_session } from "../db/schema";
import { decideAccess, type AccessDecision, type AccessOptions, type SessionInfo, type SessionUser } from "./access";

export async function applyAccess(
  db: Db,
  user: SessionUser | null | undefined,
  opts: AccessOptions,
  now = new Date(),
  session?: SessionInfo | null,
): Promise<AccessDecision> {
  const decision = decideAccess(user, opts, now, session);
  if (decision.kind === "revoke" && user) {
    await db.delete(auth_session).where(eq(auth_session.userId, user.id));
  }
  if (decision.kind === "session_too_old" && user && session) {
    await db.delete(auth_session).where(and(eq(auth_session.id, session.id), eq(auth_session.userId, user.id)));
  }
  return decision;
}
