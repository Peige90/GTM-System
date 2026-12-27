// services/users (PLAN §3.5, M3b, AC-21): the only way to manage users (the
// admin plugin's HTTP endpoints are off). Admin only. Each command is ONE
// transaction writing status, ban, role, password, sessions and user_audit
// together, keeping two invariants: status ∈ {pending, disabled} ⇔ banned
// (also a CHECK), and at least one approved admin remains.
import { randomBytes } from "node:crypto";
import { hashPassword } from "better-auth/crypto";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { DomainError } from "../../domain/errors";
import { USER_ROLES, hashEmail, type UserRole } from "../auth/policy";
import { type ServiceCtx, type Tx, assertAdmin, nowOf } from "./context";

/** A temporary password expires 24 hours after it is set (§3.5). */
export const TEMP_PASSWORD_TTL_MS = 24 * 60 * 60 * 1000;
const Id = z.uuid();

type UserRow = { id: string; email: string; name: string; role: UserRole; status: "pending" | "approved" | "disabled" };

async function lockUser(tx: Tx, id: string): Promise<UserRow> {
  const { rows } = await tx.execute<UserRow>(sql`SELECT id, email, name, role, status FROM gtm.auth_user WHERE id = ${Id.parse(id)} FOR UPDATE`);
  if (!rows[0]) throw new DomainError("NOT_FOUND", "User not found.");
  return rows[0];
}

/**
 * Locks every approved admin row, in id order, BEFORE the target row (G4
 * security S4): every command that can remove an admin takes this lock first,
 * so two admins demoting each other serialise instead of deadlocking, and the
 * second one sees the first one's change.
 */
async function lockAdmins(tx: Tx): Promise<string[]> {
  const { rows } = await tx.execute<{ id: string }>(sql`SELECT id FROM gtm.auth_user WHERE role = 'admin' AND status = 'approved' ORDER BY id FOR UPDATE`);
  return rows.map((r) => r.id);
}

/** Refuses when `target` is the last approved admin (of the set locked by lockAdmins) and the change would remove that. */
function keepLastAdmin(admins: readonly string[], target: UserRow): void {
  if (target.role !== "admin" || target.status !== "approved") return;
  if (admins.filter((id) => id !== target.id).length === 0) throw new DomainError("LAST_ADMIN", "At least one approved admin must remain.");
}

/** S3: disabling, demoting yourself or giving yourself a temporary password is refused (another admin must do it). */
function notSelf(ctx: ServiceCtx, userId: string): void {
  if (Id.parse(userId) === ctx.actor.userId) throw new DomainError("SELF_CHANGE", "Ask another admin to do this for your own account.");
}

async function audit(tx: Tx, ctx: ServiceCtx, action: string, target: UserRow, detail: Record<string, string | number | boolean> = {}): Promise<void> {
  await tx.execute(sql`
    INSERT INTO gtm.user_audit (actor_kind, actor_user_id, action, target_user_id, target_label, detail, created_at)
    VALUES ('user', ${ctx.actor.userId}, ${action}, ${target.id}, ${target.email}, ${JSON.stringify(detail)}::jsonb, ${nowOf(ctx)})`);
}

const revokeSessions = (tx: Tx, userId: string) => tx.execute(sql`DELETE FROM gtm.auth_session WHERE user_id = ${userId}`);

function run<T>(ctx: ServiceCtx, fn: (tx: Tx) => Promise<T>): Promise<T> {
  assertAdmin(ctx);
  return ctx.db.transaction(fn);
}

/** Pending → approved, ban lifted. */
export function approve(ctx: ServiceCtx, userId: string): Promise<void> {
  return run(ctx, async (tx) => {
    const u = await lockUser(tx, userId);
    if (u.status !== "pending") throw new DomainError("VALIDATION", "Only a pending user can be approved.");
    await tx.execute(sql`UPDATE gtm.auth_user SET status = 'approved', banned = false, ban_reason = NULL, updated_at = now() WHERE id = ${u.id}`);
    await audit(tx, ctx, "approve", u);
  });
}

/** A pending user is deleted (sessions and credentials cascade). */
export function reject(ctx: ServiceCtx, userId: string): Promise<void> {
  return run(ctx, async (tx) => {
    const u = await lockUser(tx, userId);
    if (u.status !== "pending") throw new DomainError("VALIDATION", "Only a pending user can be rejected.");
    await audit(tx, ctx, "reject", u);
    await tx.execute(sql`DELETE FROM gtm.auth_user WHERE id = ${u.id}`);
  });
}

/** Bulk reject of pending users (Users page). Users that are not pending are left alone. */
export function rejectMany(ctx: ServiceCtx, userIds: readonly string[]): Promise<{ rejected: number }> {
  const ids = z.array(Id).min(1).max(500).parse(userIds);
  return run(ctx, async (tx) => {
    let rejected = 0;
    for (const id of ids) {
      const { rows } = await tx.execute<UserRow>(sql`SELECT id, email, name, role, status FROM gtm.auth_user WHERE id = ${id} AND status = 'pending' FOR UPDATE`);
      if (!rows[0]) continue;
      await audit(tx, ctx, "reject", rows[0], { bulk: true });
      await tx.execute(sql`DELETE FROM gtm.auth_user WHERE id = ${id}`);
      rejected++;
    }
    return { rejected };
  });
}

/** Disable: banned, every session revoked at once. Never the last approved admin (yourself included). */
export function disable(ctx: ServiceCtx, userId: string): Promise<void> {
  return run(ctx, async (tx) => {
    notSelf(ctx, userId);
    const admins = await lockAdmins(tx);
    const u = await lockUser(tx, userId);
    if (u.status === "disabled") return;
    keepLastAdmin(admins, u);
    await tx.execute(sql`UPDATE gtm.auth_user SET status = 'disabled', banned = true, ban_reason = 'disabled', updated_at = now() WHERE id = ${u.id}`);
    await revokeSessions(tx, u.id);
    await audit(tx, ctx, "disable", u, { from: u.status });
  });
}

/** Enable a disabled user: approved, ban lifted. */
export function enable(ctx: ServiceCtx, userId: string): Promise<void> {
  return run(ctx, async (tx) => {
    const u = await lockUser(tx, userId);
    if (u.status !== "disabled") throw new DomainError("VALIDATION", "Only a disabled user can be enabled.");
    await tx.execute(sql`UPDATE gtm.auth_user SET status = 'approved', banned = false, ban_reason = NULL, updated_at = now() WHERE id = ${u.id}`);
    await audit(tx, ctx, "enable", u);
  });
}

/** Change role; the user's sessions are revoked so the new role applies at the next request. */
export function changeRole(ctx: ServiceCtx, userId: string, roleInput: unknown): Promise<void> {
  const role = z.enum(USER_ROLES).parse(roleInput);
  return run(ctx, async (tx) => {
    if (role !== "admin") notSelf(ctx, userId);
    const admins = await lockAdmins(tx);
    const u = await lockUser(tx, userId);
    if (u.role === role) return;
    if (role !== "admin") keepLastAdmin(admins, u);
    await tx.execute(sql`UPDATE gtm.auth_user SET role = ${role}, updated_at = now() WHERE id = ${u.id}`);
    await revokeSessions(tx, u.id);
    await audit(tx, ctx, "change_role", u, { from: u.role, to: role });
  });
}

/**
 * Temporary password: a new random password (shown to the admin once), must
 * change at next sign-in, expires in 24 hours, every session revoked, failed
 * sign-in counters of the email cleared. `hashKey` = BETTER_AUTH_SECRET (key of
 * the email hash in auth_failures).
 */
export function setTempPassword(ctx: ServiceCtx, userId: string, hashKey: string | undefined = process.env.BETTER_AUTH_SECRET): Promise<{ password: string; expiresAt: Date }> {
  if (!hashKey || hashKey.length < 32) throw new Error("BETTER_AUTH_SECRET must be set (at least 32 characters).");
  return run(ctx, async (tx) => {
    notSelf(ctx, userId);
    const u = await lockUser(tx, userId);
    if (u.status !== "approved") throw new DomainError("VALIDATION", "Only an approved user can get a temporary password.");
    const password = randomBytes(15).toString("base64url");
    const expiresAt = new Date(nowOf(ctx).getTime() + TEMP_PASSWORD_TTL_MS);
    const hash = await hashPassword(password);
    const upd = await tx.execute(sql`UPDATE gtm.auth_account SET password = ${hash}, updated_at = now() WHERE user_id = ${u.id} AND provider_id = 'credential'`);
    if (!upd.rowCount) throw new DomainError("VALIDATION", "This user has no password sign-in.");
    await tx.execute(sql`UPDATE gtm.auth_user SET must_change_password = true, temp_password_expires_at = ${expiresAt}, updated_at = now() WHERE id = ${u.id}`);
    await revokeSessions(tx, u.id);
    await tx.execute(sql`DELETE FROM gtm.auth_failures WHERE email_hash = ${hashEmail(u.email, hashKey)}`);
    await audit(tx, ctx, "set_temp_password", u);
    return { password, expiresAt };
  });
}
