// Core of scripts/unlock-user.ts (plan §3.5 "Mở khoá khẩn cấp", setup plan §3.3),
// separate from prompting so it is tested.
import { hashPassword } from "better-auth/crypto";
import { and, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import type { Pool } from "pg";
import * as schema from "../../src/server/db/schema";
import { auth_account, auth_session, auth_user, authFailures, userAudit } from "../../src/server/db/schema";
import { PASSWORD_MAX, PASSWORD_MIN, hashEmail, normalizeEmail } from "../../src/server/auth/policy";

export type UnlockResult = { failuresCleared: number; userFound: boolean; passwordReset: boolean };

/**
 * In one transaction: delete every auth_failures row of the email (all
 * scopes, matched by the keyed email hash, even when no user has that email,
 * e.g. the HMAC canary), and write a user_audit row (actor_kind = script).
 * With `newPassword`: also set the credential password (Better Auth's hasher),
 * delete the user's sessions and clear must_change_password /
 * temp_password_expires_at. `hashKey` must be the app's BETTER_AUTH_SECRET.
 */
export async function unlockUser(
  pool: Pool,
  input: { email: string; newPassword?: string },
  hashKey: string,
): Promise<UnlockResult> {
  if (!hashKey || hashKey.length < 32) throw new Error("BETTER_AUTH_SECRET (at least 32 characters) is required.");
  const email = normalizeEmail(input.email);
  if (!email) throw new Error("Give an email.");
  if (input.newPassword !== undefined) {
    if (input.newPassword.length < PASSWORD_MIN) throw new Error(`The password needs at least ${PASSWORD_MIN} characters.`);
    if (input.newPassword.length > PASSWORD_MAX) throw new Error(`The password can have at most ${PASSWORD_MAX} characters.`);
  }
  const passwordHash = input.newPassword !== undefined ? await hashPassword(input.newPassword) : null;
  const db = drizzle(pool, { schema });
  return db.transaction(async (tx) => {
    const cleared = await tx
      .delete(authFailures)
      .where(eq(authFailures.emailHash, hashEmail(email, hashKey)))
      .returning({ scope: authFailures.scope });
    const [user] = await tx
      .select({ id: auth_user.id })
      .from(auth_user)
      .where(eq(sql`lower(${auth_user.email})`, email));
    if (passwordHash !== null) {
      if (!user) throw new Error("No user with this email: cannot set a password.");
      const updated = await tx
        .update(auth_account)
        .set({ password: passwordHash, updatedAt: new Date() })
        .where(and(eq(auth_account.userId, user.id), eq(auth_account.providerId, "credential")))
        .returning({ id: auth_account.id });
      if (updated.length === 0) throw new Error("This user has no password account.");
      await tx.delete(auth_session).where(eq(auth_session.userId, user.id));
      await tx
        .update(auth_user)
        .set({ mustChangePassword: false, tempPasswordExpiresAt: null, updatedAt: new Date() })
        .where(eq(auth_user.id, user.id));
    }
    await tx.insert(userAudit).values({
      actorKind: "script",
      actorUserId: null,
      action: passwordHash !== null ? "unlock_user_password" : "unlock_user",
      targetUserId: user?.id ?? null,
      targetLabel: email,
      detail: { script: "unlock-user", failuresCleared: cleared.length, passwordReset: passwordHash !== null },
    });
    return { failuresCleared: cleared.length, userFound: !!user, passwordReset: passwordHash !== null };
  });
}
