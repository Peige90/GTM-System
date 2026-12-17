// Change your own password (§3.5) in ONE transaction: access re-check,
// current-password verification, new hash, flag reset, and sign-out of every
// other session. Uses Better Auth's own hasher; no HTTP endpoint is involved.
// Wrong current passwords are counted (scope `pwchange`): 5 in 15 minutes
// lock the form for 15 minutes.
import { hashPassword, verifyPassword } from "better-auth/crypto";
import { and, eq, ne } from "drizzle-orm";
import type { Db } from "../db/client";
import { authFailures, auth_account, auth_session, auth_user } from "../db/schema";
import { bumpCounter } from "./failures";
import {
  PASSWORD_MAX,
  PASSWORD_MIN,
  PWCHANGE_FAILURE_LIMIT,
  PWCHANGE_SCOPE,
  accessProblem,
  hashEmail,
  isLocked,
} from "./policy";

export type ChangePasswordResult = "changed" | "wrong_password" | "locked" | "not_allowed" | "invalid_password";

export async function changeOwnPassword(
  db: Db,
  who: { userId: string; sessionId: string },
  currentPassword: string,
  newPassword: string,
  /** BETTER_AUTH_SECRET: key of the email hash in auth_failures. */
  hashKey: string,
  now = new Date(),
): Promise<ChangePasswordResult> {
  if (newPassword.length < PASSWORD_MIN || newPassword.length > PASSWORD_MAX) return "invalid_password";
  return db.transaction(async (tx) => {
    const [user] = await tx.select().from(auth_user).where(eq(auth_user.id, who.userId)).for("update");
    // Same rule as the guard (must_change_password is allowed here), re-checked under the row lock.
    if (!user || accessProblem(user, now)) return "not_allowed";
    const [session] = await tx
      .select({ id: auth_session.id })
      .from(auth_session)
      .where(and(eq(auth_session.id, who.sessionId), eq(auth_session.userId, who.userId)));
    if (!session) return "not_allowed";
    const [account] = await tx
      .select({ id: auth_account.id, password: auth_account.password })
      .from(auth_account)
      .where(and(eq(auth_account.userId, who.userId), eq(auth_account.providerId, "credential")))
      .for("update");
    if (!account?.password) return "not_allowed";

    const emailHash = hashEmail(user.email, hashKey);
    const counter = and(eq(authFailures.emailHash, emailHash), eq(authFailures.scope, PWCHANGE_SCOPE));
    const [failures] = await tx.select().from(authFailures).where(counter).for("update");
    if (isLocked(failures, now)) return "locked";
    if (!(await verifyPassword({ hash: account.password, password: currentPassword }))) {
      // Only the counter is written; the password, flags and sessions stay as they are.
      const lockStarted = await bumpCounter(tx, emailHash, PWCHANGE_SCOPE, PWCHANGE_FAILURE_LIMIT, false, now, {
        fixedLock: true,
      });
      return lockStarted ? "locked" : "wrong_password";
    }
    await tx.delete(authFailures).where(counter);

    await tx
      .update(auth_account)
      .set({ password: await hashPassword(newPassword), updatedAt: now })
      .where(eq(auth_account.id, account.id));
    await tx
      .update(auth_user)
      .set({ mustChangePassword: false, tempPasswordExpiresAt: null, updatedAt: now })
      .where(eq(auth_user.id, who.userId));
    await tx
      .delete(auth_session)
      .where(and(eq(auth_session.userId, who.userId), ne(auth_session.id, who.sessionId)));
    return "changed";
  });
}

/** Entry point for the Server Action, which may not import the database client itself. */
export async function changeOwnPasswordNow(
  who: { userId: string; sessionId: string },
  currentPassword: string,
  newPassword: string,
): Promise<ChangePasswordResult> {
  const hashKey = process.env.BETTER_AUTH_SECRET;
  if (!hashKey || hashKey.length < 32) throw new Error("BETTER_AUTH_SECRET must be set (at least 32 characters).");
  const { getDb } = await import("../db/client");
  return changeOwnPassword(getDb(), who, currentPassword, newPassword, hashKey);
}
