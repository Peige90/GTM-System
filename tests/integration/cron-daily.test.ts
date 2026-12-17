import { randomBytes } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { runDailyCleanup } from "@/server/cron/daily";
import { harness, registeredApprovedUser, signIn, signUp, strongPassword, uniqueEmail, userRow } from "./helpers";

const h = harness();
afterAll(() => h.close());

const DAY = 24 * 60 * 60 * 1000;
const key = () => randomBytes(16).toString("hex");

describe("daily cron cleanup (M0.9), run as gtm_app", () => {
  it("removes only expired rows and audits deleted pending accounts without PII", async () => {
    const now = new Date();
    const q = (sql: string, params: unknown[] = []) => h.ownerPool.query(sql, params);

    // Pending accounts: one 15 days old (deleted), one fresh (kept).
    const oldPending = uniqueEmail("old-pending");
    const newPending = uniqueEmail("new-pending");
    expect((await signUp(h, oldPending, strongPassword())).status).toBe(200);
    expect((await signUp(h, newPending, strongPassword())).status).toBe(200);
    await q("UPDATE gtm.auth_user SET created_at = $2 WHERE email = $1", [oldPending, new Date(now.getTime() - 15 * DAY)]);
    const oldId = (await userRow(h, oldPending))!.id as string;

    // Approved users are never touched, however old.
    const approved = await registeredApprovedUser(h, "old-approved");
    await q("UPDATE gtm.auth_user SET created_at = $2 WHERE email = $1", [approved.email, new Date(now.getTime() - 400 * DAY)]);

    // Sessions: one expired, one live.
    const live = await signIn(h, approved.email, approved.password);
    expect(live.status).toBe(200);
    const userId = (await userRow(h, approved.email))!.id as string;
    const expiredToken = key();
    await q(
      "INSERT INTO gtm.auth_session (token, user_id, expires_at, created_at, updated_at) VALUES ($1, $2, $3, $3, $3)",
      [expiredToken, userId, new Date(now.getTime() - DAY)],
    );

    // Rate-limit rows: stale and fresh.
    const staleKey = key();
    const freshKey = key();
    await q("INSERT INTO gtm.auth_rate_limit (key, count, last_request) VALUES ($1, 1, $2), ($3, 1, $4)", [
      staleKey,
      now.getTime() - 2 * 60 * 60 * 1000,
      freshKey,
      now.getTime(),
    ]);

    // Failure rows: long expired, and one whose lock is still running.
    const goneHash = key();
    const lockedHash = key();
    await q(
      "INSERT INTO gtm.auth_failures (email_hash, count, first_at, locked_until, lock_level) VALUES ($1, 3, $2, NULL, 0), ($3, 10, $2, $4, 3)",
      [goneHash, new Date(now.getTime() - 3 * DAY), lockedHash, new Date(now.getTime() + 60 * 60 * 1000)],
    );

    // Verification rows.
    const oldVerification = key();
    await q("INSERT INTO gtm.auth_verification (identifier, value, expires_at) VALUES ($1, 'x', $2)", [
      oldVerification,
      new Date(now.getTime() - DAY),
    ]);

    const result = await runDailyCleanup(h.appDb, now);
    expect(result.pendingUsers).toBeGreaterThanOrEqual(1);

    expect(await userRow(h, oldPending)).toBeUndefined();
    expect(await userRow(h, newPending)).toBeDefined();
    expect(await userRow(h, approved.email)).toBeDefined();

    const audit = await q("SELECT actor_kind, actor_user_id, action, target_label, detail FROM gtm.user_audit WHERE target_user_id = $1", [oldId]);
    expect(audit.rows).toHaveLength(1);
    expect(audit.rows[0]).toMatchObject({ actor_kind: "system", actor_user_id: null, action: "pending_expired", target_label: null });
    expect(JSON.stringify(audit.rows[0].detail)).not.toContain(oldPending);

    const sessions = await q("SELECT token FROM gtm.auth_session WHERE user_id = $1", [userId]);
    expect(sessions.rows.map((r) => r.token)).not.toContain(expiredToken);
    expect(sessions.rows.length).toBeGreaterThanOrEqual(1);

    const rl = await q("SELECT key FROM gtm.auth_rate_limit WHERE key = ANY($1)", [[staleKey, freshKey]]);
    expect(rl.rows.map((r) => r.key)).toEqual([freshKey]);

    const fails = await q("SELECT email_hash FROM gtm.auth_failures WHERE email_hash = ANY($1)", [[goneHash, lockedHash]]);
    expect(fails.rows.map((r) => r.email_hash)).toEqual([lockedHash]);

    const ver = await q("SELECT 1 FROM gtm.auth_verification WHERE identifier = $1", [oldVerification]);
    expect(ver.rowCount).toBe(0);
  });
});

describe("daily cron: trusted sign-in IPs", () => {
  it("deletes trusted IPs older than 30 days and keeps recent ones", async () => {
    const now = new Date();
    const oldEmail = key();
    const newEmail = key();
    await h.ownerPool.query(
      "INSERT INTO gtm.auth_trusted_ips (email_hash, ip_hash, last_success_at) VALUES ($1, 'ip-a', $2), ($3, 'ip-b', $4)",
      [oldEmail, new Date(now.getTime() - 31 * DAY), newEmail, new Date(now.getTime() - 29 * DAY)],
    );
    const result = await runDailyCleanup(h.appDb, now);
    expect(result.trustedIps).toBeGreaterThanOrEqual(1);
    const { rows } = await h.ownerPool.query("SELECT email_hash FROM gtm.auth_trusted_ips WHERE email_hash = ANY($1)", [
      [oldEmail, newEmail],
    ]);
    expect(rows.map((r) => r.email_hash)).toEqual([newEmail]);
  });
});

describe("daily cron: import batches (staged rows hold PII)", () => {
  it("clears staged rows older than 24h: staged -> expired, failed stays failed; fresh and committed batches untouched", async () => {
    const now = new Date();
    const rows = JSON.stringify([{ Company: "Synthetic Co" }]);
    const insert = async (status: string, ageMs: number, staged: string | null) =>
      (
        await h.ownerPool.query<{ id: string }>(
          "INSERT INTO gtm.import_batches (status, staged_rows, created_at) VALUES ($1, $2::jsonb, $3) RETURNING id",
          [status, staged, new Date(now.getTime() - ageMs)],
        )
      ).rows[0]!.id;
    const oldStaged = await insert("staged", 25 * 60 * 60 * 1000, rows);
    const freshStaged = await insert("staged", 23 * 60 * 60 * 1000, rows);
    const oldFailed = await insert("failed", 25 * 60 * 60 * 1000, rows);
    const freshFailed = await insert("failed", 60 * 60 * 1000, rows);
    const committed = await insert("committed", 30 * DAY, null);

    const result = await runDailyCleanup(h.appDb, now);
    expect(result.importBatchesExpired).toBeGreaterThanOrEqual(1);
    expect(result.importBatchesCleared).toBeGreaterThanOrEqual(2);

    const { rows: after } = await h.ownerPool.query<{ id: string; status: string; has_rows: boolean }>(
      "SELECT id, status, staged_rows IS NOT NULL AS has_rows FROM gtm.import_batches WHERE id = ANY($1)",
      [[oldStaged, freshStaged, oldFailed, freshFailed, committed]],
    );
    const byId = Object.fromEntries(after.map((r) => [r.id, { status: r.status, hasRows: r.has_rows }]));
    expect(byId[oldStaged]).toEqual({ status: "expired", hasRows: false });
    expect(byId[freshStaged]).toEqual({ status: "staged", hasRows: true });
    expect(byId[oldFailed]).toEqual({ status: "failed", hasRows: false });
    expect(byId[freshFailed]).toEqual({ status: "failed", hasRows: true });
    expect(byId[committed]).toEqual({ status: "committed", hasRows: false });

    // Idempotent: a second run changes nothing.
    const again = await runDailyCleanup(h.appDb, now);
    expect(again.importBatchesCleared).toBe(0);
  });
});

describe("GET /api/cron/daily", () => {
  const SECRET = randomBytes(24).toString("hex");
  const req = (auth?: string) =>
    new Request("http://localhost:3000/api/cron/daily", { headers: auth ? { authorization: auth } : {} });

  it("answers 401 with no body when the header is missing, wrong, or no secret is configured; 200 with the secret", async () => {
    const { inject } = await import("vitest");
    const saved = { cron: process.env.CRON_SECRET, db: process.env.APP_DATABASE_URL };
    process.env.APP_DATABASE_URL = inject("appUrl");
    try {
      const { GET } = await import("@/app/api/cron/daily/route");
      delete process.env.CRON_SECRET;
      const noSecret = await GET(req(`Bearer ${SECRET}`));
      expect(noSecret.status).toBe(401);
      expect(await noSecret.text()).toBe("");

      process.env.CRON_SECRET = SECRET;
      expect((await GET(req())).status).toBe(401);
      expect((await GET(req("Bearer wrong-secret-value-123456"))).status).toBe(401);

      const ok = await GET(req(`Bearer ${SECRET}`));
      expect(ok.status).toBe(200);
      expect(await ok.text()).toBe("");
    } finally {
      if (saved.cron === undefined) delete process.env.CRON_SECRET;
      else process.env.CRON_SECRET = saved.cron;
      if (saved.db === undefined) delete process.env.APP_DATABASE_URL;
      else process.env.APP_DATABASE_URL = saved.db;
    }
  });
});
