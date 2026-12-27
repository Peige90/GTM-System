// Google sign-in side effects (user decision 27/12, security review 27/12),
// called from the Better Auth database hooks in config.ts.
import { APIError } from "better-auth/api";
import { and, eq } from "drizzle-orm";
import type { Db } from "../db/client";
import { auth_account, auth_session, auth_user, userAudit } from "../db/schema";
import { ERROR_CODES, GOOGLE_PROVIDER_ID, MESSAGES, mayLinkGoogleToAdmin } from "./policy";

/**
 * Runs BEFORE Better Auth inserts a Google account row (account.create.before),
 * so a failure here means no link. For a sign-up the user row is still inside
 * Better Auth's own transaction and invisible here: nothing to do (the sign-up
 * is audited by recordGoogleSignUp). For a link into an existing user, in one
 * transaction:
 * - an admin whose email is not @gmail.com is linked only if the Google `sub`
 *   is on GOOGLE_ADMIN_SUBS (refused otherwise, and the refusal is audited);
 * - if the user's email was never verified (every email/password registration:
 *   the app sends no email), whoever set that password never proved they own
 *   the address and Google just did: the password row and every session of the
 *   user are deleted, whatever the status;
 * - user_audit `link_google` with what was removed.
 */
export async function prepareGoogleLink(db: Db, account: { userId: string; accountId: string }, adminSubs: readonly string[]): Promise<void> {
  const refused = await db.transaction(async (tx) => {
    const [user] = await tx
      .select({ email: auth_user.email, role: auth_user.role, status: auth_user.status, emailVerified: auth_user.emailVerified })
      .from(auth_user)
      .where(eq(auth_user.id, account.userId))
      .for("update");
    if (!user) return null;
    if (user.role === "admin" && !mayLinkGoogleToAdmin(user.email, account.accountId, adminSubs)) return user.email;
    let passwordRemoved = false;
    let sessionsRevoked = 0;
    if (!user.emailVerified) {
      const removed = await tx
        .delete(auth_account)
        .where(and(eq(auth_account.userId, account.userId), eq(auth_account.providerId, "credential")))
        .returning({ id: auth_account.id });
      passwordRemoved = removed.length > 0;
      sessionsRevoked = (await tx.delete(auth_session).where(eq(auth_session.userId, account.userId)).returning({ id: auth_session.id })).length;
    }
    await tx.insert(userAudit).values({
      actorKind: "user",
      actorUserId: account.userId,
      action: "link_google",
      targetUserId: account.userId,
      targetLabel: user.email,
      detail: { provider: "google", status: user.status, passwordRemoved, sessionsRevoked },
    });
    return null;
  });
  if (refused === null) return;
  await db.insert(userAudit).values({
    actorKind: "system",
    actorUserId: null,
    action: "google_admin_link_refused",
    targetUserId: account.userId,
    targetLabel: refused,
    detail: { provider: "google" },
  });
  throw new APIError("FORBIDDEN", { message: MESSAGES.googleAdminLinkRefused, code: ERROR_CODES.googleAdminLinkRefused });
}

/** user.create.after on the Google callback: the user exists only through Google. */
export async function recordGoogleSignUp(db: Db, user: { id: string; email: string }): Promise<void> {
  await db.insert(userAudit).values({
    actorKind: "user",
    actorUserId: user.id,
    action: "sign_up_with_google",
    targetUserId: user.id,
    targetLabel: user.email,
    detail: { provider: "google" },
  });
}

/**
 * session.create.before on the Google callback (security re-check 27/12): the
 * admin rule holds on every Google sign-in, not only at the first link. A user
 * promoted to admin after linking a non-@gmail.com Google account, or whose
 * `sub` was taken off GOOGLE_ADMIN_SUBS, gets no session (audited); the
 * password sign-in is unaffected.
 */
export async function assertGoogleAdminSession(db: Db, user: { id: string; email: string; role: string | null }, adminSubs: readonly string[]): Promise<void> {
  if (user.role !== "admin") return;
  const linked = await db
    .select({ accountId: auth_account.accountId })
    .from(auth_account)
    .where(and(eq(auth_account.userId, user.id), eq(auth_account.providerId, GOOGLE_PROVIDER_ID)));
  if (linked.every((a) => mayLinkGoogleToAdmin(user.email, a.accountId, adminSubs))) return;
  await db.insert(userAudit).values({
    actorKind: "system",
    actorUserId: null,
    action: "google_admin_sign_in_refused",
    targetUserId: user.id,
    targetLabel: user.email,
    detail: { provider: "google" },
  });
  throw new APIError("FORBIDDEN", { message: MESSAGES.googleAdminLinkRefused, code: ERROR_CODES.googleAdminLinkRefused });
}

/** session.create.before on /sign-in/email: the password row can vanish between the password check and the session (a Google link removed it). */
export async function hasPasswordSignIn(db: Db, userId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: auth_account.id })
    .from(auth_account)
    .where(and(eq(auth_account.userId, userId), eq(auth_account.providerId, "credential")));
  return !!row;
}
