// POST /api/backup/access, pure half (OIDC switch 28/12): request signing and verification
// (HMAC over method|path|timestamp in ms|sha256(body), ±120 s, canonical base64url only), the key
// check (missing, short or weak: 503, never accepted), the order of checks (nothing unsigned reaches
// the limit/replay store), the op allowlist and pathname validation, with in-memory limit/replay/audit.
import { createHash, randomBytes } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  type AuditEntry,
  BACKUP_ACCESS_PATH,
  type BackupAccessDeps,
  BACKUP_URL_TTL_MS,
  SIGNATURE_HEADER,
  TIMESTAMP_HEADER,
  handleBackupAccess,
  isBackupPathname,
  parseBackupAccessBody,
  replayId,
  signBackupRequest,
  signingString,
  usableKey,
  verifyBackupRequest,
} from "@/server/backup/access";
import { memoryStore } from "@/server/backup/store";

const KEY = randomBytes(32).toString("base64url");
const NOW = Date.parse("2027-05-10T08:00:00Z");
const day = (d: string) => `gtm-backups/gtm-${d}.gtmbak`;

/** `null`: no BACKUP_ACCESS_KEY at all. */
function fakes(key: string | null = KEY) {
  const store = memoryStore();
  const audits: AuditEntry[] = [];
  const used = new Set<string>();
  const counts = new Map<string, number>();
  const presigned: Array<{ pathname: string; validUntil: Date }> = [];
  const deps: BackupAccessDeps = {
    key: key ?? undefined,
    store,
    presign: async (pathname, validUntil) => {
      presigned.push({ pathname, validUntil });
      return `https://store.private.blob.vercel-storage.com/${pathname}?sig=x`;
    },
    limit: async (bucket, rate) => {
      counts.set(bucket, (counts.get(bucket) ?? 0) + 1);
      return counts.get(bucket)! <= rate.max;
    },
    firstUse: async (sig) => !used.has(sig) && Boolean(used.add(sig)),
    audit: async (e) => {
      audits.push(e);
    },
    now: () => NOW,
  };
  /** Calls that would touch the database (the replay record and the per-IP counter). */
  const dbTouches = () => counts.size + used.size;
  return { deps, store, audits, presigned, counts, used, dbTouches };
}

const BUCKET = expect.stringMatching(/^[0-9a-f]{16}$/);
const B64URL = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
/** The same 32 MAC bytes spelled differently: the last character's 2 unused bits flipped. */
const malleated = (sig: string) => sig.slice(0, -1) + B64URL[B64URL.indexOf(sig.at(-1)!) ^ 1];

afterEach(() => {
  vi.restoreAllMocks();
});

function request(body: string, opts: { key?: string; at?: number; headers?: Record<string, string> } = {}): Request {
  const signed = signBackupRequest(opts.key ?? KEY, body, opts.at ?? NOW);
  return new Request(`http://localhost:3000${BACKUP_ACCESS_PATH}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...signed, ...opts.headers },
    body,
  });
}

describe("request signing", () => {
  const body = JSON.stringify({ op: "list" });
  const headersOf = (h: Record<string, string>) => new Headers(h);

  it("signs method|path|timestamp|sha256(body) and verifies a good signature", () => {
    const h = signBackupRequest(KEY, body, NOW);
    expect(h[TIMESTAMP_HEADER]).toBe(String(NOW));
    expect(h[SIGNATURE_HEADER]).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(signingString("POST", BACKUP_ACCESS_PATH, "1", "")).toBe("POST|/api/backup/access|1|e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    expect(verifyBackupRequest(KEY, headersOf(h), body, NOW)).toBe("ok");
  });

  it("refuses a wrong key, a tampered body, a changed timestamp and a malformed signature", () => {
    const h = signBackupRequest(KEY, body, NOW);
    expect(verifyBackupRequest(randomBytes(32).toString("base64url"), headersOf(h), body, NOW)).toBe("bad_signature");
    expect(verifyBackupRequest(KEY, headersOf(h), JSON.stringify({ op: "get", pathname: day("2027-05-09") }), NOW)).toBe("bad_signature");
    expect(verifyBackupRequest(KEY, headersOf({ ...h, [TIMESTAMP_HEADER]: String(NOW + 1) }), body, NOW)).toBe("bad_signature");
    expect(verifyBackupRequest(KEY, headersOf({ ...h, [SIGNATURE_HEADER]: "short" }), body, NOW)).toBe("bad_signature");
    expect(verifyBackupRequest(KEY, headersOf({ [TIMESTAMP_HEADER]: h[TIMESTAMP_HEADER]! }), body, NOW)).toBe("bad_signature");
  });

  it("accepts a skew of 120 s either way, refuses 121 s and a missing or non-numeric timestamp", () => {
    for (const skew of [-120_000, 120_000]) expect(verifyBackupRequest(KEY, headersOf(signBackupRequest(KEY, body, NOW + skew)), body, NOW)).toBe("ok");
    for (const skew of [-120_001, 120_001]) expect(verifyBackupRequest(KEY, headersOf(signBackupRequest(KEY, body, NOW + skew)), body, NOW)).toBe("stale");
    const h = signBackupRequest(KEY, body, NOW);
    expect(verifyBackupRequest(KEY, headersOf({ [SIGNATURE_HEADER]: h[SIGNATURE_HEADER]! }), body, NOW)).toBe("stale");
    expect(verifyBackupRequest(KEY, headersOf({ ...h, [TIMESTAMP_HEADER]: "1e9" }), body, NOW)).toBe("stale");
  });

  it("refuses a non-canonical spelling of a valid MAC (unused bits of the last character flipped)", () => {
    const h = signBackupRequest(KEY, body, NOW);
    const other = malleated(h[SIGNATURE_HEADER]!);
    expect(Buffer.from(other, "base64url").equals(Buffer.from(h[SIGNATURE_HEADER]!, "base64url"))).toBe(true);
    expect(verifyBackupRequest(KEY, headersOf({ ...h, [SIGNATURE_HEADER]: other }), body, NOW)).toBe("bad_signature");
  });

  it("the replay record keys on sha256 of the decoded MAC, not the header text", () => {
    const sig = signBackupRequest(KEY, body, NOW)[SIGNATURE_HEADER]!;
    expect(replayId(sig)).toBe(createHash("sha256").update(Buffer.from(sig, "base64url")).digest("hex"));
    expect(replayId(sig)).toBe(replayId(malleated(sig)));
  });

  it("weak keys are unusable: under 32 characters, or fewer than 8 distinct characters", () => {
    expect(usableKey(KEY)).toBe(true);
    for (const weak of [undefined, "", KEY.slice(0, 31), "a".repeat(64), "abcdefg".repeat(10)]) expect(usableKey(weak), String(weak)).toBe(false);
  });

  it("a missing or short key never verifies; the client refuses to sign with one", () => {
    const h = signBackupRequest(KEY, body, NOW);
    expect(verifyBackupRequest(undefined, headersOf(h), body, NOW)).toBe("no_key");
    expect(verifyBackupRequest("", headersOf(h), body, NOW)).toBe("no_key");
    expect(verifyBackupRequest(KEY.slice(0, 31), headersOf(h), body, NOW)).toBe("no_key");
    expect(() => signBackupRequest("too-short", body, NOW)).toThrow(/at least 32/);
  });
});

describe("op allowlist and pathname validation", () => {
  it("accepts exactly list and get with a daily backup name", () => {
    expect(parseBackupAccessBody('{"op":"list"}')).toEqual({ op: "list" });
    expect(parseBackupAccessBody(JSON.stringify({ op: "get", pathname: day("2027-05-09") }))).toEqual({ op: "get", pathname: day("2027-05-09") });
  });

  it("refuses put, delete, unknown ops, extra fields and non-objects", () => {
    for (const raw of [
      '{"op":"put","pathname":"gtm-backups/gtm-2027-05-09.gtmbak"}',
      '{"op":"del","pathname":"gtm-backups/gtm-2027-05-09.gtmbak"}',
      '{"op":"delete"}',
      '{"op":"LIST"}',
      '{"op":"list","prefix":"other/"}',
      '{"op":"get","pathname":"gtm-backups/gtm-2027-05-09.gtmbak","validUntil":9999999999999}',
      '{"op":"get"}',
      '["list"]',
      "null",
      '"list"',
      "not json",
    ])
      expect(parseBackupAccessBody(raw), raw).toBeNull();
  });

  it("pathnames: only gtm-backups/gtm-YYYY-MM-DD.gtmbak; traversal, other folders and other names refused", () => {
    expect(isBackupPathname(day("2027-05-09"))).toBe(true);
    for (const p of [
      "gtm-backups/../secret/gtm-2027-05-09.gtmbak",
      "gtm-backups/../gtm-backups/gtm-2027-05-09.gtmbak",
      "../gtm-backups/gtm-2027-05-09.gtmbak",
      "/gtm-backups/gtm-2027-05-09.gtmbak",
      "other/gtm-2027-05-09.gtmbak",
      "gtm-2027-05-09.gtmbak",
      "gtm-backups/gtm-2027-05-09.gtmbak/../x",
      "gtm-backups/gtm-2027-05-09.gtmbak?x=1",
      "gtm-backups/gtm-2027-05-09T10-00-00-000Z.gtmbak",
      "gtm-backups/readme.txt",
      "gtm-backups/sub/gtm-2027-05-09.gtmbak",
      "gtm-backups%2Fgtm-2027-05-09.gtmbak",
      "",
      42,
      null,
    ])
      expect(isBackupPathname(p), String(p)).toBe(false);
  });
});

describe("handleBackupAccess (fake store and presigner)", () => {
  it("answers 503 and touches nothing when BACKUP_ACCESS_KEY is missing, short or weak", async () => {
    for (const key of [null, "", KEY.slice(0, 31), "x".repeat(48)]) {
      const f = fakes(key);
      const res = await handleBackupAccess(request('{"op":"list"}'), f.deps);
      expect(res.status).toBe(503);
      expect(res.headers.get("cache-control")).toBe("no-store");
      expect(await res.json()).toEqual({ code: "NOT_CONFIGURED" });
      expect(f.dbTouches() + f.audits.length).toBe(0);
    }
  });

  it("order: content type, body size and signature are checked before any limit or replay work", async () => {
    const f = fakes();
    const raw = '{"op":"list"}';
    const h = signBackupRequest(KEY, raw, NOW);
    const bad = [
      new Request(`http://localhost:3000${BACKUP_ACCESS_PATH}`, { method: "POST", headers: { "content-type": "application/json" }, body: raw }),
      request(raw, { headers: { "content-type": "text/plain" } }),
      request(JSON.stringify({ op: "list", pad: "x".repeat(2000) })),
      request(raw, { at: NOW - 121_000 }),
      request(raw, { key: randomBytes(32).toString("base64url") }),
      new Request(`http://localhost:3000${BACKUP_ACCESS_PATH}`, { method: "POST", headers: { "content-type": "application/json", ...h, [SIGNATURE_HEADER]: malleated(h[SIGNATURE_HEADER]!) }, body: raw }),
    ];
    for (const r of bad) expect([401, 413, 415]).toContain((await handleBackupAccess(r, f.deps)).status);
    expect(f.dbTouches()).toBe(0);
    expect((await handleBackupAccess(request(raw), f.deps)).status).toBe(200);
    expect(f.dbTouches()).toBe(2);
  });

  it("refusals are logged with the keyed IP bucket only (never the IP, key or signature); success audits carry the bucket", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const f = fakes();
    const r = request('{"op":"list"}', { key: randomBytes(32).toString("base64url"), headers: { "x-forwarded-for": "203.0.113.9" } });
    const sig = r.headers.get(SIGNATURE_HEADER)!;
    expect((await handleBackupAccess(r, f.deps)).status).toBe(401);
    expect(warn).toHaveBeenCalledTimes(1);
    const line = String(warn.mock.calls[0]![0]);
    expect(JSON.parse(line)).toEqual({ event: "backup_access_refused", code: "UNAUTHORIZED", ipBucket: BUCKET });
    for (const secret of ["203.0.113.9", KEY, sig]) expect(line).not.toContain(secret);
    expect((await handleBackupAccess(request('{"op":"list"}', { headers: { "x-forwarded-for": "203.0.113.9" } }), f.deps)).status).toBe(200);
    expect(f.audits).toEqual([{ op: "list", count: 0, ipBucket: JSON.parse(line).ipBucket }]);
  });

  it("a failing limit or replay store answers 503 no-store, not an unhandled error", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const f = fakes();
    for (const broken of [{ firstUse: async () => Promise.reject(new Error("db down")) }, { limit: async () => Promise.reject(new Error("db down")) }]) {
      const res = await handleBackupAccess(request('{"op":"list"}', { at: NOW - randomBytes(2).readUInt16BE() }), { ...f.deps, ...broken });
      expect(res.status).toBe(503);
      expect(res.headers.get("cache-control")).toBe("no-store");
      expect(await res.json()).toEqual({ code: "UNAVAILABLE" });
    }
    expect(f.audits).toEqual([]);
  });

  it("list: backup names only, no-store, one audit entry; get: a presigned URL valid 10 minutes for a listed name", async () => {
    const f = fakes();
    await f.store.put(day("2027-05-08"), new Uint8Array([1, 2, 3]));
    await f.store.put(day("2027-05-09"), new Uint8Array([4, 5]));
    f.store.files.set("gtm-backups/readme.txt", { bytes: new Uint8Array(1), uploadedAt: new Date(NOW) });
    const res = await handleBackupAccess(request('{"op":"list"}'), f.deps);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const { backups } = (await res.json()) as { backups: Array<{ pathname: string; size: number; uploadedAt: string }> };
    expect(backups.map((b) => [b.pathname, b.size])).toEqual([[day("2027-05-08"), 3], [day("2027-05-09"), 2]]);
    expect(backups.every((b) => !Number.isNaN(Date.parse(b.uploadedAt)))).toBe(true);
    expect(f.audits).toEqual([{ op: "list", count: 2, ipBucket: BUCKET }]);

    const got = await handleBackupAccess(request(JSON.stringify({ op: "get", pathname: day("2027-05-09") })), f.deps);
    expect(got.status).toBe(200);
    expect(got.headers.get("cache-control")).toBe("no-store");
    expect(await got.json()).toEqual({ pathname: day("2027-05-09"), url: expect.stringMatching(/^https:\/\//), expiresAt: new Date(NOW + BACKUP_URL_TTL_MS).toISOString() });
    expect(f.presigned).toEqual([{ pathname: day("2027-05-09"), validUntil: new Date(NOW + 10 * 60_000) }]);
    expect(f.audits.at(-1)).toEqual({ op: "get", pathname: day("2027-05-09"), ipBucket: BUCKET });
  });

  it("get of a valid name that is not in the store: 404, nothing presigned or audited; bad names and ops: 400", async () => {
    const f = fakes();
    await f.store.put(day("2027-05-09"), new Uint8Array([1]));
    expect((await handleBackupAccess(request(JSON.stringify({ op: "get", pathname: day("2027-05-01") })), f.deps)).status).toBe(404);
    for (const body of [JSON.stringify({ op: "get", pathname: "gtm-backups/../x/gtm-2027-05-09.gtmbak" }), JSON.stringify({ op: "put", pathname: day("2027-05-10") }), '{"op":"del"}']) {
      const res = await handleBackupAccess(request(body), f.deps);
      expect(res.status, body).toBe(400);
    }
    expect(f.presigned).toEqual([]);
    expect(f.audits).toEqual([]);
  });

  it("refuses a stale, unsigned, wrongly keyed, tampered or replayed request with 401", async () => {
    const f = fakes();
    expect(await (await handleBackupAccess(request('{"op":"list"}', { at: NOW - 121_000 }), f.deps)).json()).toEqual({ code: "STALE" });
    const unsigned = new Request(`http://localhost:3000${BACKUP_ACCESS_PATH}`, { method: "POST", headers: { "content-type": "application/json" }, body: '{"op":"list"}' });
    expect((await handleBackupAccess(unsigned, f.deps)).status).toBe(401);
    expect((await handleBackupAccess(request('{"op":"list"}', { key: randomBytes(32).toString("base64url") }), f.deps)).status).toBe(401);
    const h = signBackupRequest(KEY, '{"op":"list"}', NOW);
    const tampered = new Request(`http://localhost:3000${BACKUP_ACCESS_PATH}`, { method: "POST", headers: { "content-type": "application/json", ...h }, body: '{"op":"list" }' });
    expect((await handleBackupAccess(tampered, f.deps)).status).toBe(401);
    const once = () => new Request(`http://localhost:3000${BACKUP_ACCESS_PATH}`, { method: "POST", headers: { "content-type": "application/json", ...h }, body: '{"op":"list"}' });
    expect((await handleBackupAccess(once(), f.deps)).status).toBe(200);
    const again = await handleBackupAccess(once(), f.deps);
    expect(again.status).toBe(401);
    expect(await again.json()).toEqual({ code: "REPLAYED" });
    expect(f.audits).toHaveLength(1);
    expect([...f.used]).toEqual([replayId(h[SIGNATURE_HEADER]!)]);
  });

  it("refuses a non-JSON body (415) and one over 1 KB (413); a store failure is 502 without detail", async () => {
    const f = fakes();
    expect((await handleBackupAccess(request('{"op":"list"}', { headers: { "content-type": "text/plain" } }), f.deps)).status).toBe(415);
    expect((await handleBackupAccess(request(JSON.stringify({ op: "list", pad: "x".repeat(2000) })), f.deps)).status).toBe(413);
    vi.spyOn(console, "error").mockImplementation(() => {});
    const failing = { ...f.deps, store: { list: async () => Promise.reject(new Error("store down")) } };
    const res = await handleBackupAccess(request('{"op":"list"}'), failing);
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ code: "STORE" });
  });

  it("rate limit per client IP, counted for signed requests only: the request over the limit answers 429", async () => {
    const f = fakes();
    const deps = { ...f.deps, rate: { windowMs: 60_000, max: 2 } };
    let n = 0;
    // A different second each time, so no request is a replay of another.
    const from = (ip: string) => request('{"op":"list"}', { headers: { "x-forwarded-for": ip }, at: NOW - 1000 * n++ });
    expect((await handleBackupAccess(from("10.0.0.1"), deps)).status).toBe(200);
    expect((await handleBackupAccess(from("10.0.0.1"), deps)).status).toBe(200);
    expect((await handleBackupAccess(from("10.0.0.1"), deps)).status).toBe(429);
    expect((await handleBackupAccess(from("10.0.0.2"), deps)).status).toBe(200);
    // Buckets are keyed hashes, never the address itself.
    expect([...f.counts.keys()].join(" ")).not.toContain("10.0.0");
  });
});
