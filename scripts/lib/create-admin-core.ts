// Core of scripts/create-admin.ts, separate from prompting so it is tested.
import { hashPassword } from "better-auth/crypto";
import { and, desc, eq, inArray } from "drizzle-orm";
import type { Pool } from "pg";
import { createDb } from "../../src/server/db/safe-db";
import { auth_account, auth_user, userAudit } from "../../src/server/db/schema";
import { clearFailures } from "../../src/server/auth/failures";
import { PASSWORD_MAX, PASSWORD_MIN, mayLinkGoogleToAdmin, normalizeEmail } from "../../src/server/auth/policy";

export type NewAdmin = { email: string; name: string; password: string };
/** An admin who signs in with Google only: no password is asked for, generated or stored. */
export type NewGoogleOnlyAdmin = { email: string; name: string };

export type CreateAdminArgs = { googleOnly: false } | { googleOnly: true; email: string; name: string };

const USAGE = "Usage: pnpm create-admin [--target production]  or  pnpm create-admin --google-only --email <address>@gmail.com --name <name> [--target production]";

/** argv of scripts/create-admin.ts. --email and --name belong to --google-only; the password mode asks at the prompt. */
export function parseCreateAdminArgs(argv: readonly string[]): CreateAdminArgs {
  const values: Record<string, string> = {};
  let googleOnly = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "--google-only") googleOnly = true;
    else if (a === "--target" || a === "--email" || a === "--name") {
      const v = argv[i + 1];
      if (v === undefined || v.startsWith("--")) throw new Error(`${a} needs a value. ${USAGE}`);
      values[a] = v;
      i++;
    } else throw new Error(`Unknown argument ${a}. ${USAGE}`);
  }
  if (!googleOnly) {
    if (values["--email"] !== undefined || values["--name"] !== undefined) throw new Error(`--email and --name go with --google-only; without it the script asks at the prompt. ${USAGE}`);
    return { googleOnly: false };
  }
  if (!values["--email"]) throw new Error(`--google-only needs --email. ${USAGE}`);
  return { googleOnly: true, email: values["--email"], name: values["--name"] ?? "Admin" };
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function validateNewAdmin(input: NewAdmin): string | null {
  if (!EMAIL_RE.test(normalizeEmail(input.email))) return "Enter a valid email address.";
  if (!input.name.trim()) return "Enter a name.";
  if (input.password.length < PASSWORD_MIN) return `The password needs at least ${PASSWORD_MIN} characters.`;
  if (input.password.length > PASSWORD_MAX) return `The password can have at most ${PASSWORD_MAX} characters.`;
  return null;
}

export function validateGoogleOnlyAdmin(input: NewGoogleOnlyAdmin): string | null {
  const email = normalizeEmail(input.email);
  if (!EMAIL_RE.test(email)) return "Enter a valid email address.";
  if (!input.name.trim()) return "Enter a name.";
  // No Google `sub` is known before the first sign-in, so GOOGLE_ADMIN_SUBS cannot vouch for it: only @gmail.com links.
  if (!mayLinkGoogleToAdmin(email, "", [])) {
    return "--google-only needs an @gmail.com address: Google links into an admin outside @gmail.com only when that Google account's sub is on GOOGLE_ADMIN_SUBS (SETUP.md phase 9, step 4b). Use create-admin without --google-only for this email.";
  }
  return null;
}

function adminUserValues(email: string, name: string, now: Date) {
  return {
    name: name.trim(),
    email,
    // The admin typed this email on the Mac with the owner role: treated as
    // verified, so a later Google sign-in links without removing anything.
    emailVerified: true,
    role: "admin" as const,
    status: "approved" as const,
    banned: false,
    banReason: null,
    mustChangePassword: false,
    createdAt: now,
    updatedAt: now,
  };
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
      // The same holds for a --google-only admin before its first Google sign-in: a fallback password.
      const u = existing[0]!;
      const methods = await tx.select({ id: auth_account.id }).from(auth_account).where(eq(auth_account.userId, u.id));
      if (u.role !== "admin" || u.status !== "approved" || u.banned || methods.length > 0) throw new Error("A user with this email already exists.");
      // Which of the two, by the latest of its create_admin / post_rebuild audit rows (security review 28/12).
      const [last] = await tx
        .select({ action: userAudit.action, detail: userAudit.detail })
        .from(userAudit)
        .where(and(eq(userAudit.targetUserId, u.id), eq(userAudit.actorKind, "script"), inArray(userAudit.action, ["create_admin", "post_rebuild"])))
        .orderBy(desc(userAudit.createdAt))
        .limit(1);
      const after = last?.action === "create_admin" && last.detail?.google_only === true ? "google_only_fallback" : "post-rebuild";
      await tx.insert(auth_account).values({ accountId: u.id, providerId: "credential", userId: u.id, password: passwordHash, createdAt: now, updatedAt: now });
      await tx.update(auth_user).set({ emailVerified: true, mustChangePassword: false, updatedAt: now }).where(eq(auth_user.id, u.id));
      await tx.insert(userAudit).values({ actorKind: "script", actorUserId: null, action: "create_admin_password", targetUserId: u.id, targetLabel: email, detail: { script: "create-admin", after } });
      await clearFailures(tx, email, hashKey);
      return { userId: u.id };
    }
    const [user] = await tx.insert(auth_user).values(adminUserValues(email, input.name, now)).returning({ id: auth_user.id });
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

/**
 * Google-only admin (user request 28/12): in one transaction, the same
 * approved, unbanned, email-verified admin as createAdmin but with NO
 * auth_account row, so nobody can sign in until that Gmail's first Google
 * sign-in links into this user (prepareGoogleLink: @gmail.com admin, verified
 * email, nothing removed). user_audit `create_admin` (actor_kind script, same
 * target_label as migration 0008 matches) notes `google_only: true`; the
 * email's failure counters are cleared. Any existing user with this email is
 * refused, including an admin left without a sign-in method by post-rebuild.
 */
export async function createGoogleOnlyAdmin(pool: Pool, input: NewGoogleOnlyAdmin, hashKey: string): Promise<{ userId: string }> {
  const problem = validateGoogleOnlyAdmin(input);
  if (problem) throw new Error(problem);
  if (!hashKey || hashKey.length < 32) throw new Error("BETTER_AUTH_SECRET (at least 32 characters) is required.");
  const email = normalizeEmail(input.email);
  const db = createDb(pool);
  return db.transaction(async (tx) => {
    const existing = await tx.select({ id: auth_user.id }).from(auth_user).where(eq(auth_user.email, email));
    if (existing.length > 0) throw new Error("A user with this email already exists.");
    const [user] = await tx.insert(auth_user).values(adminUserValues(email, input.name, new Date())).returning({ id: auth_user.id });
    if (!user) throw new Error("Could not create the user.");
    await tx.insert(userAudit).values({
      actorKind: "script",
      actorUserId: null,
      action: "create_admin",
      targetUserId: user.id,
      targetLabel: email,
      detail: { script: "create-admin", google_only: true },
    });
    await clearFailures(tx, email, hashKey);
    return { userId: user.id };
  });
}
