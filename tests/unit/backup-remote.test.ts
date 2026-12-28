// The Mac side of the OIDC switch (28/12): backup:status and backup:pull read the store through a
// local fake of the app (the real POST /api/backup/access handler over HTTP, with an in-memory store,
// limit, replay and audit) and a fake Blob host that serves presigned, expiring GET URLs. Every
// existing check still runs end to end: pinned signature, signed date vs name (rollback), decryption.
import { createHmac, randomBytes } from "node:crypto";
import { mkdtempSync, readdirSync, statSync } from "node:fs";
import { type IncomingMessage, type Server, type ServerResponse, createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { pullBackup } from "../../scripts/lib/backup-files";
import { blobDownloadHost, downloadTimeoutMs, isBlobDownloadUrl, remoteBackupStore } from "../../scripts/lib/backup-remote";
import { storeStatus } from "../../scripts/lib/backup-status";
import { type AuditEntry, BACKUP_ACCESS_PATH, handleBackupAccess } from "@/server/backup/access";
import { encryptBackup, generateBackupKeyPair, generateSigningKeyPair } from "@/server/backup/envelope";
import { MIGRATIONS_TABLE, BACKUP_FORMAT, serializeBackup, sha256 } from "@/server/backup/logical";
import { BACKUP_PREFIX, memoryStore } from "@/server/backup/store";

const KEY = randomBytes(32).toString("base64url");
const enc = generateBackupKeyPair();
const cron = generateSigningKeyPair();
const signers = [{ name: "cron", publicKey: cron.verifyKey }];
const DAY = 86_400_000;
const dateOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const nameOf = (ms: number) => `${BACKUP_PREFIX}gtm-${dateOf(ms)}.gtmbak`;

/** A whole (empty) backup, encrypted to the test key and signed by the test cron key at `at`. */
function backupFile(at: number, signingKey = cron.signingKey): Uint8Array {
  const plain = serializeBackup({
    manifest: {
      format: BACKUP_FORMAT,
      createdAt: new Date(at).toISOString(),
      source: { host: "test", database: "gtm", role: "gtm_backup", serverVersion: "17" },
      latestMigration: null,
      tables: [{ table: MIGRATIONS_TABLE, rows: 0, sha256: sha256(""), recordSha256: "0".repeat(64), excluded: false }],
    },
    data: { [MIGRATIONS_TABLE]: "" },
  });
  return encryptBackup(plain, { publicKey: enc.publicKey, signingKey }, new Date(at));
}

const store = memoryStore();
const audits: AuditEntry[] = [];
const blobSecret = randomBytes(16).toString("hex");
let server: Server;
let origin = "";
let serverKey: string | undefined = KEY;
let urlTtlOverride: number | null = null;
/** Fake Blob host behaviours: answer with a redirect, stream without Content-Length, or never answer the app call. */
let mode: "normal" | "redirect" | "chunked" | "hang-api" = "normal";
const used = new Set<string>();
const STORE_ID = "abcd1234efgh";

async function toRequest(req: IncomingMessage): Promise<Request> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const headers = new Headers();
  for (const [k, v] of Object.entries(req.headers)) if (typeof v === "string") headers.set(k, v);
  return new Request(`${origin}${req.url}`, { method: req.method, headers, body: chunks.length ? Buffer.concat(chunks) : undefined });
}

const blobSig = (pathname: string, until: number) => createHmac("sha256", blobSecret).update(`${pathname}|${until}`).digest("hex");

async function handle(req: IncomingMessage, res: ServerResponse) {
  const url = new URL(req.url ?? "/", origin);
  if (req.method === "POST" && url.pathname === BACKUP_ACCESS_PATH) {
    if (mode === "hang-api") return;
    const out = await handleBackupAccess(await toRequest(req), {
      key: serverKey,
      store,
      presign: async (pathname, validUntil) => {
        const until = urlTtlOverride ?? validUntil.getTime();
        return `${origin}/blob/${pathname}?until=${until}&sig=${blobSig(pathname, until)}`;
      },
      limit: async () => true,
      firstUse: async (sig) => !used.has(sig) && Boolean(used.add(sig)),
      audit: async (e) => {
        audits.push(e);
      },
    });
    res.writeHead(out.status, Object.fromEntries(out.headers));
    res.end(Buffer.from(await out.arrayBuffer()));
    return;
  }
  if (req.method === "GET" && url.pathname.startsWith("/blob/")) {
    const pathname = url.pathname.slice("/blob/".length);
    const until = Number(url.searchParams.get("until"));
    if (url.searchParams.get("sig") !== blobSig(pathname, until) || until < Date.now()) {
      res.writeHead(403).end();
      return;
    }
    const f = store.files.get(pathname);
    if (!f) {
      res.writeHead(404).end();
      return;
    }
    if (mode === "redirect") {
      res.writeHead(302, { location: `${origin}/elsewhere/${pathname}` }).end();
      return;
    }
    if (mode === "chunked") {
      // No Content-Length: the cap must hold while streaming.
      res.writeHead(200, { "content-type": "application/octet-stream" });
      for (let i = 0; i < f.bytes.byteLength; i += 1000) res.write(Buffer.from(f.bytes.subarray(i, i + 1000)));
      res.end();
      return;
    }
    res.writeHead(200, { "content-type": "application/octet-stream", "content-length": String(f.bytes.byteLength) });
    res.end(Buffer.from(f.bytes));
    return;
  }
  res.writeHead(404).end();
}

beforeAll(async () => {
  server = createServer((req, res) => {
    handle(req, res).catch(() => res.writeHead(500).end());
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => {
  server.closeAllConnections();
  return new Promise<void>((resolve) => server.close(() => resolve()));
});

const remote = (key = KEY, extra: { maxBytes?: number; apiTimeoutMs?: number } = {}) => remoteBackupStore({ appUrl: origin, key, blobStoreId: STORE_ID, allowDownload: (u) => u.origin === origin, ...extra });
const reset = () => {
  mode = "normal";
  store.files.clear();
  audits.length = 0;
  serverKey = KEY;
  urlTtlOverride = null;
};

describe("backup:status through the app", () => {
  it("PASS: counts the files, checks the newest file's signature and signed date", async () => {
    reset();
    const now = Date.now();
    await store.put(nameOf(now - DAY), backupFile(now - DAY));
    await store.put(nameOf(now), backupFile(now));
    const s = await storeStatus(remote(), new Date(now), signers);
    expect(s).toMatchObject({ ok: true, count: 2, newest: dateOf(now), ageDays: 0, signer: "cron", newestSignedAt: new Date(now).toISOString() });
    expect(audits).toEqual([{ op: "list", count: 2, ipBucket: expect.any(String) }, { op: "get", pathname: nameOf(now), ipBucket: expect.any(String) }]);
  });

  it("FAIL: an old genuine file re-uploaded under today's name (rollback), or one signed by an unpinned key", async () => {
    reset();
    const now = Date.now();
    await store.put(nameOf(now), backupFile(now - 30 * DAY));
    expect(await storeStatus(remote(), new Date(now), signers)).toMatchObject({ ok: false, problem: expect.stringMatching(/rollback/) });
    reset();
    await store.put(nameOf(now), backupFile(now, generateSigningKeyPair().signingKey));
    expect(await storeStatus(remote(), new Date(now), signers)).toMatchObject({ ok: false, problem: expect.stringMatching(/unknown signer/) });
  });
});

describe("backup:pull through the app", () => {
  it("downloads the newest by presigned URL, keeps it (mode 600) and opens it whole; --date picks a day", async () => {
    reset();
    const now = Date.now();
    await store.put(nameOf(now - 2 * DAY), backupFile(now - 2 * DAY));
    await store.put(nameOf(now), backupFile(now));
    const dir = path.join(mkdtempSync(path.join(tmpdir(), "gtm-pull-")), "GTM-backups");
    const r = await pullBackup(remote(), { dir, privateKey: () => enc.privateKey, signers });
    expect(r).toMatchObject({ file: path.join(dir, path.basename(nameOf(now))), count: 2, signer: "cron", createdAt: new Date(now).toISOString() });
    expect(statSync(r.file).mode & 0o777).toBe(0o600);
    expect(r.backup.manifest.tables).toHaveLength(1);
    const again = await pullBackup(remote(), { dir, privateKey: () => enc.privateKey, signers });
    expect(again.file).toBe(r.file);
    const older = await pullBackup(remote(), { dir, date: dateOf(now - 2 * DAY), privateKey: () => enc.privateKey, signers });
    expect(path.basename(older.file)).toBe(path.basename(nameOf(now - 2 * DAY)));
    await expect(pullBackup(remote(), { dir, date: "2001-01-01", privateKey: () => enc.privateKey, signers })).rejects.toThrow(/No backup for 2001-01-01/);
  });

  it("refuses a rolled-back or tampered file before keeping it and before reading the private key", async () => {
    const now = Date.now();
    const dir = mkdtempSync(path.join(tmpdir(), "gtm-pull-"));
    let keyReads = 0;
    const privateKey = () => {
      keyReads++;
      return enc.privateKey;
    };
    reset();
    await store.put(nameOf(now), backupFile(now - 10 * DAY));
    await expect(pullBackup(remote(), { dir, privateKey, signers })).rejects.toThrow(/rollback/);
    reset();
    const bytes = Buffer.from(backupFile(now));
    bytes[bytes.length - 5]! ^= 0xff;
    await store.put(nameOf(now), bytes);
    await expect(pullBackup(remote(), { dir, privateKey, signers })).rejects.toThrow(/signature/i);
    expect(readdirSync(dir)).toEqual([]);
    expect(keyReads).toBe(0);
  });
});

describe("the remote store", () => {
  it("never writes or deletes", async () => {
    await expect(remote().put(nameOf(Date.now()), new Uint8Array(1))).rejects.toThrow(/never writes/);
    await expect(remote().del([nameOf(Date.now())])).rejects.toThrow(/never deletes/);
  });

  it("explains a key that differs from Vercel's, a missing Vercel key, and refuses non-backup names", async () => {
    reset();
    await expect(remote(randomBytes(32).toString("base64url")).list(BACKUP_PREFIX)).rejects.toThrow(/BACKUP_ACCESS_KEY must equal Keychain gtm-backup-access-key/);
    serverKey = undefined;
    await expect(remote().list(BACKUP_PREFIX)).rejects.toThrow(/no BACKUP_ACCESS_KEY yet/);
    await expect(remote().get("gtm-backups/../x/gtm-2027-01-01.gtmbak")).rejects.toThrow(/not a backup pathname/);
    await expect(remote().list("other/")).rejects.toThrow(/only the backup prefix/);
  });

  it("an expired presigned URL fails; a download URL off the Blob host, a missing file and an oversized one are handled", async () => {
    reset();
    const now = Date.now();
    await store.put(nameOf(now), backupFile(now));
    urlTtlOverride = now - 1000;
    await expect(remote().get(nameOf(now))).rejects.toThrow(/download failed \(403\)/);
    urlTtlOverride = null;
    // Default policy: only https on <GTM_BLOB_STORE_ID>.private.blob.vercel-storage.com (this fake host is http://127.0.0.1).
    await expect(remoteBackupStore({ appUrl: origin, key: KEY, blobStoreId: STORE_ID }).get(nameOf(now))).rejects.toThrow(/does not point to the private Blob store/);
    expect(await remote().get(nameOf(now - 5 * DAY))).toBeNull();
    const huge: typeof fetch = async (input, init) => {
      if (String(input).includes("/blob/")) return new Response(new Uint8Array(8), { status: 200, headers: { "content-length": String(300 * 1024 * 1024) } });
      return fetch(input, init);
    };
    await expect(remoteBackupStore({ appUrl: origin, key: KEY, blobStoreId: STORE_ID, fetch: huge, allowDownload: (u) => u.origin === origin }).get(nameOf(now))).rejects.toThrow(/larger than 256 MB/);
  });

  it("a redirect from the Blob host is refused (no bytes from anywhere else)", async () => {
    reset();
    const now = Date.now();
    await store.put(nameOf(now), backupFile(now));
    mode = "redirect";
    await expect(remote().get(nameOf(now))).rejects.toThrow(/download failed.*redirected/);
  });

  it("a stream over the cap without Content-Length is cut off while reading", async () => {
    reset();
    const now = Date.now();
    await store.put(nameOf(now), new Uint8Array(5000));
    mode = "chunked";
    await expect(remote(KEY, { maxBytes: 4096 }).get(nameOf(now))).rejects.toThrow(/larger than 256 MB/);
    expect((await remote(KEY, { maxBytes: 8192 }).get(nameOf(now)))?.byteLength).toBe(5000);
  });

  it("a call to the app that never answers times out", async () => {
    reset();
    mode = "hang-api";
    await expect(remote(KEY, { apiTimeoutMs: 200 }).list(BACKUP_PREFIX)).rejects.toThrow(/could not be reached \(TimeoutError\)/);
  });

  it("download timeouts grow with the listed size", () => {
    expect(downloadTimeoutMs(0)).toBe(60_000);
    expect(downloadTimeoutMs(256 * 1024 * 1024)).toBe(60_000 + 2048_000);
    // A bad listed size is clamped instead of throwing or waiting for hours.
    for (const bad of [-1, Number.NaN, Number.POSITIVE_INFINITY]) expect(downloadTimeoutMs(bad)).toBe(60_000);
    expect(downloadTimeoutMs(10 * 1024 * 1024 * 1024)).toBe(60_000 + 2048_000);
  });
});

describe("isBlobDownloadUrl: only this store's host", () => {
  const ok = `https://${STORE_ID}.private.blob.vercel-storage.com/gtm-backups/gtm-2027-01-01.gtmbak?vercel-blob-delegation=x`;
  it("accepts the store's own https host, from an id written with store_ or upper case", () => {
    expect(blobDownloadHost("store_AbCd1234EfGh")).toBe(`${STORE_ID}.private.blob.vercel-storage.com`);
    expect(isBlobDownloadUrl(new URL(ok), STORE_ID)).toBe(true);
    expect(isBlobDownloadUrl(new URL(ok), "store_ABCD1234EFGH")).toBe(true);
    expect(isBlobDownloadUrl(new URL(ok.replace(".com/", ".com:443/")), STORE_ID)).toBe(true);
  });
  it.each([
    ["another store", "https://zzzz9999yyyy.private.blob.vercel-storage.com/x"],
    ["a port", `https://${STORE_ID}.private.blob.vercel-storage.com:8443/x`],
    ["the bare suffix", "https://private.blob.vercel-storage.com/x"],
    ["user info", `https://u:p@${STORE_ID}.private.blob.vercel-storage.com/x`],
    ["a user name only", `https://u@${STORE_ID}.private.blob.vercel-storage.com/x`],
    ["a suffix attack", `https://${STORE_ID}.private.blob.vercel-storage.com.evil.example/x`],
    ["a prefix attack", `https://evil${STORE_ID}.private.blob.vercel-storage.com/x`],
    ["a sub-subdomain", `https://a.${STORE_ID}.private.blob.vercel-storage.com/x`],
    ["a trailing dot", `https://${STORE_ID}.private.blob.vercel-storage.com./x`],
    ["the public host", `https://${STORE_ID}.public.blob.vercel-storage.com/x`],
    ["plain http", `http://${STORE_ID}.private.blob.vercel-storage.com/x`],
  ])("refuses %s", (_what, u) => {
    expect(isBlobDownloadUrl(new URL(u), STORE_ID)).toBe(false);
  });
});
