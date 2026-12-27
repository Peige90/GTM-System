// Core of scripts/create-admin.ts, separate from prompting so it is tested.
import { hashPassword } from "better-auth/crypto";
import { eq } from "drizzle-orm";
import type { Pool } from "pg";
import { createDb } from "../../src/server/db/safe-db";
import { auth_account, auth_user, userAudit } from "../../src/server/db/schema";
import { clearFailures } from "../../src/server/auth/failures";
import { PASSWORD_MAX, PASSWORD_MIN, normalizeEmail } from "../../src/server/auth/policy";

export type NewAdmin = { email: string; name: string; password: string };

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function validateNewAdmin(input: NewAdmin): string | null {
  if (!EMAIL_RE.test(normalizeEmail(input.email))) return "Enter a valid email address.";
  if (!input.name.trim()) return "Enter a name.";
  if (input.password.length < PASSWORD_MIN) return `The password needs at least ${PASSWORD_MIN} characters.`;
  if (input.password.length > PASSWORD_MAX) return `The password can have at most ${PASSWORD_MAX} characters.`;
  return null;
}

/**
 * In one transaction: an approved, unbanned admin with a credential account
 * (password hashed by Better Auth's hasher), a `user_audit` row
 * (actor_kind = script), and the email's failure counters cleared. `hashKey`
 * must be the app's BETTER_AUTH_SECRET (auth_failures keys are keyed hashes).
 */
export async function createAdmin(pool: Pool, input: NewAdmin, hashKey: string): Promise<{ userId: string }> {
  const problem = validateNewAdmin(input);
  if (problem) throw new Error(problem);
  if (!hashKey || hashKey.length < 32) throw new Error("BETTER_AUTH_SECRET (at least 32 characters) is required.");
  const email = normalizeEmail(input.email);
  const passwordHash = await hashPassword(input.password);
  const db = createDb(pool);
  return db.transaction(async (tx) => {
    const existing = await tx.select({ id: auth_user.id, role: auth_user.role, status: auth_user.status, banned: auth_user.banned }).from(auth_user).where(eq(auth_user.email, email));
    const now = new Date();
    if (existing.length > 0) {
      // After post-rebuild (G6 security S1): the kept admin has no sign-in method left and gets a fresh password here.
      const u = existing[0]!;
      const methods = await tx.select({ id: auth_account.id }).from(auth_account).where(eq(auth_account.userId, u.id));
      if (u.role !== "admin" || u.status !== "approved" || u.banned || methods.length > 0) throw new Error("A user with this email already exists.");
      await tx.insert(auth_account).values({ accountId: u.id, providerId: "credential", userId: u.id, password: passwordHash, createdAt: now, updatedAt: now });
      await tx.update(auth_user).set({ emailVerified: true, mustChangePassword: false, updatedAt: now }).where(eq(auth_user.id, u.id));
      await tx.insert(userAudit).values({ actorKind: "script", actorUserId: null, action: "create_admin_password", targetUserId: u.id, targetLabel: email, detail: { script: "create-admin", after: "post-rebuild" } });
      await clearFailures(tx, email, hashKey);
      return { userId: u.id };
    }
    const [user] = await tx
      .insert(auth_user)
      .values({
        name: input.name.trim(),
        email,
        // The admin typed this email on the Mac with the owner role: treated as
        // verified, so a later Google sign-in links without removing the password.
        emailVerified: true,
        role: "admin",
        status: "approved",
        banned: false,
        banReason: null,
        mustChangePassword: false,
        createdAt: now,
        updatedAt: now,
      })
      .returning({ id: auth_user.id });
    if (!user) throw new Error("Could not create the user.");
    await tx.insert(auth_account).values({
      accountId: user.id,
      providerId: "credential",
      userId: user.id,
      password: passwordHash,
      createdAt: now,
      updatedAt: now,
    });
    await tx.insert(userAudit).values({
      actorKind: "script",
      actorUserId: null,
      action: "create_admin",
      targetUserId: user.id,
      targetLabel: email,
      detail: { script: "create-admin" },
    });
    await clearFailures(tx, email, hashKey);
    return { userId: user.id };
  });
}
