// S-8: unlock-user (and create-admin) with the HMAC key the production path
// reads from Keychain gtm-auth-secret (injected here).
import { afterAll, describe, expect, it } from "vitest";
import { createAdmin } from "../../scripts/lib/create-admin-core";
import { readHashKey } from "../../scripts/lib/target-db";
import { unlockUser } from "../../scripts/lib/unlock-user-core";
import { hashEmail } from "@/server/auth/policy";
import { harness, signIn, strongPassword, uniqueEmail, userRow } from "./helpers";

const h = harness();
afterAll(() => h.close());

// The production path: key read from Keychain "gtm-auth-secret" (fake lookup returns the harness secret).
const keychainKey = () => readHashKey("production", { secret: (s) => (s === "gtm-auth-secret" ? h.secret : "") });

async function addFailures(email: string, scopes: string[]) {
  for (const scope of scopes) {
    await h.ownerPool.query(
      "INSERT INTO gtm.auth_failures (email_hash, scope, count, locked_until) VALUES ($1, $2, 10, now() + interval '1 hour')",
      [hashEmail(email, h.secret), scope],
    );
  }
}

async function failureCount(email: string) {
  return (await h.ownerPool.query("SELECT 1 FROM gtm.auth_failures WHERE email_hash = $1", [hashEmail(email, h.secret)])).rowCount;
}

describe("unlock-user (S-8)", () => {
  it("clears every scope by email hash even when no user has the email (HMAC canary)", async () => {
    const canary = uniqueEmail("canary");
    await addFailures(canary, ["global", "ip:abc123", "pwchange"]);
    const r = await unlockUser(h.ownerPool, { email: canary.toUpperCase() }, keychainKey());
    expect(r).toEqual({ failuresCleared: 3, userFound: false, passwordReset: false });
    expect(await failureCount(canary)).toBe(0);
    const audit = await h.ownerPool.query("SELECT actor_kind, action, target_user_id, detail FROM gtm.user_audit WHERE target_label = $1", [canary]);
    expect(audit.rows).toEqual([
      { actor_kind: "script", action: "unlock_user", target_user_id: null, detail: { script: "unlock-user", failuresCleared: 3, passwordReset: false } },
    ]);
  });

  it("reports 0 rows when nothing matches (key mismatch is visible to the CLI)", async () => {
    const email = uniqueEmail("nothing");
    await addFailures(email, ["global"]);
    const wrongKey = "w".repeat(64);
    expect((await unlockUser(h.ownerPool, { email }, wrongKey)).failuresCleared).toBe(0);
    expect(await failureCount(email)).toBe(1);
  });

  it("with a new password: revokes sessions, clears the flags, writes user_audit, old password stops working", async () => {
    const email = uniqueEmail("locked-admin");
    const oldPassword = strongPassword();
    const { userId } = await createAdmin(h.ownerPool, { email, name: "Admin", password: oldPassword }, keychainKey());
    expect((await signIn(h, email, oldPassword)).status).toBe(200);
    await h.ownerPool.query(
      "UPDATE gtm.auth_user SET must_change_password = true, temp_password_expires_at = now() + interval '1 day' WHERE id = $1",
      [userId],
    );
    await addFailures(email, ["global", "ip:def456"]);
    const sessionsBefore = (await h.ownerPool.query("SELECT 1 FROM gtm.auth_session WHERE user_id = $1", [userId])).rowCount;
    expect(sessionsBefore).toBeGreaterThan(0);

    const newPassword = strongPassword();
    const r = await unlockUser(h.ownerPool, { email, newPassword }, keychainKey());
    expect(r).toEqual({ failuresCleared: 2, userFound: true, passwordReset: true });

    expect((await h.ownerPool.query("SELECT 1 FROM gtm.auth_session WHERE user_id = $1", [userId])).rowCount).toBe(0);
    expect(await userRow(h, email)).toMatchObject({ must_change_password: false, temp_password_expires_at: null });
    const audit = await h.ownerPool.query("SELECT action, actor_kind, target_user_id, detail FROM gtm.user_audit WHERE target_user_id = $1 ORDER BY created_at", [
      userId,
    ]);
    expect(audit.rows.map((a) => a.action)).toEqual(["create_admin", "unlock_user_password"]);
    expect(JSON.stringify(audit.rows)).not.toContain(newPassword);
    expect((await signIn(h, email, oldPassword)).status).not.toBe(200);
    expect((await signIn(h, email, newPassword)).status).toBe(200);
  });

  it("refuses a short password, or a password for an unknown email, without deleting anything", async () => {
    const email = uniqueEmail("ghost");
    await addFailures(email, ["global"]);
    await expect(unlockUser(h.ownerPool, { email, newPassword: "short" }, keychainKey())).rejects.toThrow(/12/);
    await expect(unlockUser(h.ownerPool, { email, newPassword: strongPassword() }, keychainKey())).rejects.toThrow(/No user/);
    expect(await failureCount(email)).toBe(1);
    await expect(unlockUser(h.ownerPool, { email }, "short-key")).rejects.toThrow(/BETTER_AUTH_SECRET/);
  });
});
