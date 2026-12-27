// user_audit for Google sign-in (user decision 27/12), called by the
// Better Auth account hook after a Google account row is written.
import { and, eq } from "drizzle-orm";
import type { Db } from "../db/client";
import { auth_account, auth_user, userAudit } from "../db/schema";

/**
 * A new Google account row is either a sign-up via Google (the user's only
 * account) or a link to an existing account with the same verified email.
 * Linking into a still-pending account removes its password: whoever
 * registered that email with a password never proved they own it, and Google
 * just did, so the account can only be used through Google from now on.
 */
export async function recordGoogleAccount(db: Db, userId: string): Promise<void> {
  await db.transaction(async (tx) => {
    const [user] = await tx.select({ email: auth_user.email, status: auth_user.status }).from(auth_user).where(eq(auth_user.id, userId)).for("update");
    if (!user) return;
    const accounts = await tx.select({ providerId: auth_account.providerId }).from(auth_account).where(eq(auth_account.userId, userId));
    const signUp = accounts.length === 1;
    let passwordRemoved = false;
    if (!signUp && user.status === "pending") {
      const removed = await tx
        .delete(auth_account)
        .where(and(eq(auth_account.userId, userId), eq(auth_account.providerId, "credential")))
        .returning({ id: auth_account.id });
      passwordRemoved = removed.length > 0;
    }
    await tx.insert(userAudit).values({
      actorKind: "user",
      actorUserId: userId,
      action: signUp ? "sign_up_with_google" : "link_google",
      targetUserId: userId,
      targetLabel: user.email,
      detail: signUp ? { provider: "google" } : { provider: "google", status: user.status, passwordRemoved },
    });
  });
}
