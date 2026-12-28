// POST /api/backup/access against the test database as gtm_app (OIDC switch 28/12): the handler with
// a fake BackupStore and a fake presigner, and the real limit / replay / audit tables. Also the route
// module itself answers 503 while BACKUP_ACCESS_KEY is unset.
import { randomBytes, randomInt } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { backupAccessStore } from "@/server/auth/backup-access";
import { BACKUP_ACCESS_PATH, type BackupAccessDeps, handleBackupAccess, signBackupRequest } from "@/server/backup/access";
import { memoryStore } from "@/server/backup/store";
import { freshIp, harness } from "./helpers";

const h = harness();
afterAll(() => h.close());

const KEY = randomBytes(32).toString("base64url");
// A year no other test uses, so this file's rows are its own.
const year = 3000 + randomInt(0, 6000);
const name = (d: string) => `gtm-backups/gtm-${year}-${d}.gtmbak`;

/** A key of its own per test: the same body signed in the same second elsewhere is not a replay here. */
function deps(now: () => number = Date.now) {
  const store = memoryStore();
  const presigned: string[] = [];
  const d: BackupAccessDeps & { key: string } = {
    key: randomBytes(32).toString("base64url"),
    store,
    presign: async (pathname, validUntil) => {
      presigned.push(pathname);
      return `https://store.private.blob.vercel-storage.com/${pathname}?until=${validUntil.getTime()}`;
    },
    ...backupAccessStore(() => h.appDb),
    now,
  };
  return { d, store, presigned };
}

let second = 0;
function call(d: BackupAccessDeps & { key: string }, body: unknown, ip: string, atMs?: number): Promise<Response> {
  const raw = JSON.stringify(body);
  // Distinct timestamps: two identical bodies signed at the same millisecond would be one signature (a replay).
  const at = atMs ?? Date.now() - 1000 * (second++ % 100);
  const headers = { "content-type": "application/json", "x-forwarded-for": ip, ...signBackupRequest(d.key, raw, at) };
  return handleBackupAccess(new Request(`http://localhost:3000${BACKUP_ACCESS_PATH}`, { method: "POST", headers, body: raw }), d);
}

const auditRows = async (label: string) =>
  (await h.ownerPool.query("SELECT actor_kind, actor_user_id, action, target_label, detail FROM gtm.user_audit WHERE target_label = $1 ORDER BY created_at", [label])).rows;

describe("POST /api/backup/access", () => {
  it("list and get: backup names, a presigned URL for a listed name, one audit row each (actor script, no secret)", async () => {
    const { d, store, presigned } = deps();
    await store.put(name("01-02"), new Uint8Array(10));
    await store.put(name("01-03"), new Uint8Array(20));
    const ip = freshIp();

    const listed = await call(d, { op: "list" }, ip);
    expect(listed.status).toBe(200);
    expect(listed.headers.get("cache-control")).toBe("no-store");
    const { backups } = (await listed.json()) as { backups: Array<{ pathname: string; size: number }> };
    expect(backups.map((b) => [b.pathname, b.size])).toEqual([[name("01-02"), 10], [name("01-03"), 20]]);

    const got = await call(d, { op: "get", pathname: name("01-03") }, ip);
    expect(got.status).toBe(200);
    expect(((await got.json()) as { url: string }).url).toContain(name("01-03"));
    expect(presigned).toEqual([name("01-03")]);
    const rows = await auditRows(name("01-03"));
    expect(rows).toEqual([{ actor_kind: "script", actor_user_id: null, action: "backup_access_get", target_label: name("01-03"), detail: { op: "get", pathname: name("01-03"), ipBucket: expect.stringMatching(/^[0-9a-f]{16}$/) } }]);
    expect(JSON.stringify(rows)).not.toContain(d.key);

    // Not in the store: 404 and no audit row.
    expect((await call(d, { op: "get", pathname: name("01-09") }, ip)).status).toBe(404);
    expect(await auditRows(name("01-09"))).toEqual([]);
    const listAudit = await h.ownerPool.query("SELECT detail FROM gtm.user_audit WHERE action = 'backup_access_list' AND detail->>'count' = '2' ORDER BY created_at DESC LIMIT 1");
    expect(listAudit.rows[0]?.detail).toMatchObject({ op: "list", count: 2 });
  });

  it("a replayed request is refused (the used signature is stored); a wrong key writes nothing", async () => {
    const { d, store } = deps();
    await store.put(name("02-01"), new Uint8Array(1));
    const ip = freshIp();
    const raw = JSON.stringify({ op: "get", pathname: name("02-01") });
    const headers = { "content-type": "application/json", "x-forwarded-for": ip, ...signBackupRequest(d.key, raw) };
    const send = () => handleBackupAccess(new Request(`http://localhost:3000${BACKUP_ACCESS_PATH}`, { method: "POST", headers, body: raw }), d);
    expect((await send()).status).toBe(200);
    const again = await send();
    expect(again.status).toBe(401);
    expect(await again.json()).toEqual({ code: "REPLAYED" });
    expect(await auditRows(name("02-01"))).toHaveLength(1);

    const other = randomBytes(32).toString("base64url");
    const forged = { "content-type": "application/json", "x-forwarded-for": ip, ...signBackupRequest(other, raw) };
    expect((await handleBackupAccess(new Request(`http://localhost:3000${BACKUP_ACCESS_PATH}`, { method: "POST", headers: forged, body: raw }), d)).status).toBe(401);
    expect(await auditRows(name("02-01"))).toHaveLength(1);
  });

  it("concurrent identical requests: exactly one 200, the others are replays", async () => {
    const { d, store } = deps();
    await store.put(name("03-01"), new Uint8Array(1));
    const raw = JSON.stringify({ op: "get", pathname: name("03-01") });
    const headers = { "content-type": "application/json", "x-forwarded-for": freshIp(), ...signBackupRequest(d.key, raw) };
    const statuses = await Promise.all(Array.from({ length: 6 }, () => handleBackupAccess(new Request(`http://localhost:3000${BACKUP_ACCESS_PATH}`, { method: "POST", headers, body: raw }), d).then((r) => r.status)));
    expect(statuses.sort()).toEqual([200, 401, 401, 401, 401, 401]);
    expect(await auditRows(name("03-01"))).toHaveLength(1);
  });

  it("rate limit per IP in gtm.auth_rate_limit (signed requests only): the request over the limit is 429, another IP is not, the window resets; no raw IP stored", async () => {
    let now = Date.now();
    const { d } = deps(() => now);
    const limited = { ...d, rate: { windowMs: 60_000, max: 3 } };
    const ip = freshIp();
    for (let i = 0; i < 3; i++) expect((await call(limited, { op: "list" }, ip, now - 1000 * i)).status).toBe(200);
    const over = await call(limited, { op: "list" }, ip, now - 5000);
    expect(over.status).toBe(429);
    expect(await over.json()).toEqual({ code: "RATE_LIMITED" });
    expect((await call(limited, { op: "list" }, freshIp(), now - 6000)).status).toBe(200);
    // An unsigned request is refused before any database work: it writes no row.
    const count = async () => (await h.ownerPool.query<{ n: number }>("SELECT count(*)::int AS n FROM gtm.auth_rate_limit WHERE key LIKE 'backup-access:%'")).rows[0]!.n;
    const rowsBefore = await count();
    for (const ipx of [ip, freshIp()]) {
      expect((await handleBackupAccess(new Request(`http://localhost:3000${BACKUP_ACCESS_PATH}`, { method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": ipx }, body: "{}" }), limited)).status).toBe(401);
    }
    expect(await count()).toBe(rowsBefore);
    now += 61_000;
    expect((await call(limited, { op: "list" }, ip, now)).status).toBe(200);
    const keys = (await h.ownerPool.query<{ key: string }>("SELECT key FROM gtm.auth_rate_limit WHERE key LIKE 'backup-access:%'")).rows.map((r) => r.key);
    expect(keys.some((k) => k.startsWith("backup-access:ip:"))).toBe(true);
    expect(keys.some((k) => k.startsWith("backup-access:sig:"))).toBe(true);
    expect(keys.join(" ")).not.toContain(ip);
  });

  it("the route answers 503 with no-store while BACKUP_ACCESS_KEY is unset or short, before any store or database work", async () => {
    const saved = process.env.BACKUP_ACCESS_KEY;
    try {
      const { POST } = await import("@/app/api/backup/access/route");
      for (const key of [undefined, "short-key"]) {
        if (key === undefined) delete process.env.BACKUP_ACCESS_KEY;
        else process.env.BACKUP_ACCESS_KEY = key;
        const raw = '{"op":"list"}';
        const res = await POST(new Request(`http://localhost:3000${BACKUP_ACCESS_PATH}`, { method: "POST", headers: { "content-type": "application/json", ...signBackupRequest(KEY, raw) }, body: raw }));
        expect(res.status).toBe(503);
        expect(res.headers.get("cache-control")).toBe("no-store");
      }
    } finally {
      if (saved === undefined) delete process.env.BACKUP_ACCESS_KEY;
      else process.env.BACKUP_ACCESS_KEY = saved;
    }
  });
});
