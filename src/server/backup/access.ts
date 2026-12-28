// POST /api/backup/access (user decision 28/12, Blob by OIDC): how the Mac reads the private backup
// store now that no static Blob token exists. The Mac signs each request with BACKUP_ACCESS_KEY
// (Keychain gtm-backup-access-key = the Vercel variable): HMAC-SHA256 over
// `POST|/api/backup/access|<unix milliseconds>|<sha256 hex of the body>`, sent in x-gtm-timestamp and
// x-gtm-signature (milliseconds, so two identical requests a moment apart are not taken for a replay). The server refuses a missing or short key (503), a clock skew over 120 s, a
// wrong signature and a signature already used (401), and more than 20 requests per IP in
// 10 minutes (429). Two operations only: `list` (backup names, sizes, times) and `get` (a
// presigned GET URL for one listed backup, valid 10 minutes). No bytes pass through the
// function and nothing is written or deleted. Backups are encrypted and signed; the decryption
// key is only on the Mac. The signing half is shared with the Mac client (no `server-only`).
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { BACKUP_NAME_RE, BACKUP_PREFIX, type BackupPresigner, type BackupStore } from "./store";

export const BACKUP_ACCESS_PATH = "/api/backup/access";
export const BACKUP_ACCESS_KEY_MIN_LENGTH = 32;
export const BACKUP_ACCESS_MAX_SKEW_S = 120;
/** Lifetime of a presigned GET URL (at most 10 minutes). */
export const BACKUP_URL_TTL_MS = 10 * 60_000;
export const BACKUP_ACCESS_MAX_BODY_BYTES = 1024;
export const BACKUP_ACCESS_RATE = { windowMs: 10 * 60_000, max: 20 } as const;
export const TIMESTAMP_HEADER = "x-gtm-timestamp";
export const SIGNATURE_HEADER = "x-gtm-signature";

export type BackupAccessOp = { op: "list" } | { op: "get"; pathname: string };
export type BackupListing = { pathname: string; size: number; uploadedAt: string };
export type AuditEntry = { op: "list"; count: number } | { op: "get"; pathname: string };
export type RateLimit = { windowMs: number; max: number };

export type BackupAccessDeps = {
  /** BACKUP_ACCESS_KEY; missing or shorter than 32 characters: every request answers 503. */
  key: string | undefined;
  store: Pick<BackupStore, "list">;
  presign: BackupPresigner;
  /** Counts one request of `bucket` in its window; false once over `rate.max`. */
  limit: (bucket: string, rate: RateLimit, nowMs: number) => Promise<boolean>;
  /** Records a verified signature; false when it was already used (replay). */
  firstUse: (signature: string, nowMs: number) => Promise<boolean>;
  audit: (entry: AuditEntry) => Promise<void>;
  rate?: RateLimit;
  now?: () => number;
};

export function usableKey(key: string | undefined): key is string {
  return typeof key === "string" && key.length >= BACKUP_ACCESS_KEY_MIN_LENGTH;
}

export function signingString(method: string, path: string, timestamp: string, body: string): string {
  return `${method}|${path}|${timestamp}|${createHash("sha256").update(body, "utf8").digest("hex")}`;
}

function mac(key: string, method: string, path: string, timestamp: string, body: string): Buffer {
  return createHmac("sha256", key).update(signingString(method, path, timestamp, body), "utf8").digest();
}

/** Headers for one request (Mac side). */
export function signBackupRequest(key: string, body: string, nowMs: number = Date.now()): Record<string, string> {
  if (!usableKey(key)) throw new Error(`The backup access key must be at least ${BACKUP_ACCESS_KEY_MIN_LENGTH} characters.`);
  const timestamp = String(Math.floor(nowMs));
  return { [TIMESTAMP_HEADER]: timestamp, [SIGNATURE_HEADER]: mac(key, "POST", BACKUP_ACCESS_PATH, timestamp, body).toString("base64url") };
}

export type Verdict = "ok" | "no_key" | "stale" | "bad_signature";

/** Server side: the key, the clock window, then the signature in constant time. */
export function verifyBackupRequest(key: string | undefined, headers: Headers, body: string, nowMs: number): Verdict {
  if (!usableKey(key)) return "no_key";
  const timestamp = headers.get(TIMESTAMP_HEADER) ?? "";
  const signature = headers.get(SIGNATURE_HEADER) ?? "";
  if (!/^\d{1,15}$/.test(timestamp) || Math.abs(nowMs - Number(timestamp)) > BACKUP_ACCESS_MAX_SKEW_S * 1000) return "stale";
  if (!/^[A-Za-z0-9_-]{43}$/.test(signature)) return "bad_signature";
  const given = Buffer.from(signature, "base64url");
  const expected = mac(key, "POST", BACKUP_ACCESS_PATH, timestamp, body);
  return given.length === expected.length && timingSafeEqual(given, expected) ? "ok" : "bad_signature";
}

/** A daily backup name under the prefix; anything else (traversal, other folders, other names) is refused. */
export function isBackupPathname(p: unknown): p is string {
  return typeof p === "string" && p.startsWith(BACKUP_PREFIX) && BACKUP_NAME_RE.test(p);
}

/** The two operations, exactly: `{op:"list"}` or `{op:"get", pathname}` with a backup name; anything else is null. */
export function parseBackupAccessBody(raw: string): BackupAccessOp | null {
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  const keys = Object.keys(o).sort().join(",");
  if (o.op === "list" && keys === "op") return { op: "list" };
  if (o.op === "get" && keys === "op,pathname" && isBackupPathname(o.pathname)) return { op: "get", pathname: o.pathname };
  return null;
}

/** First valid address of the forwarding headers, as Better Auth reads them (Vercel sets x-vercel-forwarded-for itself). */
export function clientIp(headers: Headers): string | null {
  for (const name of ["x-vercel-forwarded-for", "x-forwarded-for"]) {
    const first = headers.get(name)?.split(",")[0]?.trim();
    if (first && /^[0-9A-Fa-f:.]{2,45}$/.test(first)) return first;
  }
  return null;
}

function reply(status: number, body: unknown): Response {
  return Response.json(body, { status, headers: { "cache-control": "no-store", "x-content-type-options": "nosniff" } });
}

async function readCapped(request: Request, max: number): Promise<string | null> {
  if (!request.body) return "";
  const reader = request.body.getReader();
  const parts: Uint8Array[] = [];
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.byteLength;
    if (n > max) {
      await reader.cancel().catch(() => {});
      return null;
    }
    parts.push(value);
  }
  return Buffer.concat(parts).toString("utf8");
}

export async function handleBackupAccess(request: Request, deps: BackupAccessDeps): Promise<Response> {
  const key = deps.key;
  if (!usableKey(key)) return reply(503, { code: "NOT_CONFIGURED" });
  const now = deps.now ?? Date.now;
  const ip = clientIp(request.headers);
  const bucket = `backup-access:ip:${createHmac("sha256", key).update(`ip:${ip ?? "unknown"}`).digest("hex")}`;
  if (!(await deps.limit(bucket, deps.rate ?? BACKUP_ACCESS_RATE, now()))) return reply(429, { code: "RATE_LIMITED" });
  if (!/^application\/json(\s*;|$)/i.test(request.headers.get("content-type") ?? "")) return reply(415, { code: "CONTENT_TYPE" });
  const raw = await readCapped(request, BACKUP_ACCESS_MAX_BODY_BYTES);
  if (raw === null) return reply(413, { code: "TOO_LARGE" });
  const verdict = verifyBackupRequest(key, request.headers, raw, now());
  if (verdict === "stale") return reply(401, { code: "STALE" });
  if (verdict !== "ok") return reply(401, { code: "UNAUTHORIZED" });
  if (!(await deps.firstUse(request.headers.get(SIGNATURE_HEADER)!, now()))) return reply(401, { code: "REPLAYED" });
  const op = parseBackupAccessBody(raw);
  if (!op) return reply(400, { code: "VALIDATION" });
  try {
    const listed = (await deps.store.list(BACKUP_PREFIX)).filter((b) => isBackupPathname(b.pathname));
    if (op.op === "list") {
      const backups: BackupListing[] = listed.map((b) => ({ pathname: b.pathname, size: b.size, uploadedAt: b.uploadedAt.toISOString() }));
      await deps.audit({ op: "list", count: backups.length });
      return reply(200, { backups });
    }
    if (!listed.some((b) => b.pathname === op.pathname)) return reply(404, { code: "NOT_FOUND" });
    const expiresAt = new Date(now() + BACKUP_URL_TTL_MS);
    const url = await deps.presign(op.pathname, expiresAt);
    await deps.audit({ op: "get", pathname: op.pathname });
    return reply(200, { pathname: op.pathname, url, expiresAt: expiresAt.toISOString() });
  } catch (err) {
    console.error(JSON.stringify({ event: "backup_access_failed", op: op.op, message: err instanceof Error ? err.message : "unknown" }));
    return reply(502, { code: "STORE" });
  }
}
