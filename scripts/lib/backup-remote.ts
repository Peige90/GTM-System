// The Mac's view of the private backup store (28/12: Blob by OIDC, no static token). A BackupStore over
// POST /api/backup/access at GTM_PROD_URL, each request signed with Keychain gtm-backup-access-key:
// `list` returns the backup names; `get` asks for a presigned GET URL (10 minutes) and downloads the
// file from the backup store's own host (`<GTM_BLOB_STORE_ID>.private.blob.vercel-storage.com`, https,
// no port, no redirects) with the 256 MB cap, read as a stream. Every request has a timeout. `put` and `del` always throw:
// the Mac never writes or deletes in the store. The bytes are untrusted until the callers' checks
// (pinned signature, signed date vs name, decryption) pass, exactly as before.
import { BACKUP_ACCESS_PATH, isBackupPathname, signBackupRequest } from "../../src/server/backup/access";
import { MAX_BACKUP_FILE_BYTES } from "../../src/server/backup/logical";
import { BACKUP_PREFIX, type BackupStore, type StoredBackup, readAll } from "../../src/server/backup/store";

export type RemoteStoreOptions = {
  /** The app's https origin (prod.env GTM_PROD_URL). */
  appUrl: string;
  /** Keychain gtm-backup-access-key (= Vercel BACKUP_ACCESS_KEY). */
  key: string;
  /** prod.env GTM_BLOB_STORE_ID: the only store downloads may come from. */
  blobStoreId: string;
  fetch?: typeof fetch;
  now?: () => number;
  /** Where a presigned URL may point (default: isBlobDownloadUrl for blobStoreId); tests point it at a local server. */
  allowDownload?: (url: URL) => boolean;
  /** Download cap (default 256 MB). */
  maxBytes?: number;
  /** Timeout of each call to the app (default 30 s). */
  apiTimeoutMs?: number;
};

export const API_TIMEOUT_MS = 30_000;

/** Host of a private blob, as the SDK builds it (constructBlobUrl: `${storeId}.private.blob.vercel-storage.com`). */
export function blobDownloadHost(storeId: string): string {
  return `${storeId.replace(/^store_/, "").toLowerCase()}.private.blob.vercel-storage.com`;
}

/** A presigned GET of THIS store: https, exactly its host, the default port, no credentials in the URL. */
export function isBlobDownloadUrl(url: URL, storeId: string): boolean {
  return url.protocol === "https:" && url.port === "" && !url.username && !url.password && url.hostname === blobDownloadHost(storeId);
}

/** A minute, plus one second per 128 KiB of the listed size (a 256 MB backup: about 35 minutes). */
export function downloadTimeoutMs(size: number): number {
  // The size comes from the server's listing: clamp it so a bad value cannot make the timeout throw or run for hours.
  const s = Number.isFinite(size) && size > 0 ? Math.min(size, MAX_BACKUP_FILE_BYTES) : 0;
  return 60_000 + Math.ceil(s / (128 * 1024)) * 1000;
}

function explain(status: number, code: unknown): string {
  if (status === 503) return "The app has no BACKUP_ACCESS_KEY yet: pnpm setup:vercel-env --target production, then redeploy.";
  if (status === 401 && code === "STALE") return "The app refused the request time (more than 120 s off): check this Mac's clock (System Settings > General > Date & Time).";
  if (status === 401) return "The app refused the signature: Vercel BACKUP_ACCESS_KEY must equal Keychain gtm-backup-access-key (pnpm setup:vercel-env --target production, then redeploy).";
  if (status === 429) return "Too many backup requests from this address: wait 10 minutes and run it again.";
  return `The backup endpoint answered ${status}${typeof code === "string" ? ` ${code}` : ""}.`;
}

export function remoteBackupStore(opts: RemoteStoreOptions): BackupStore {
  const f = opts.fetch ?? fetch;
  const now = opts.now ?? Date.now;
  const allow = opts.allowDownload ?? ((u: URL) => isBlobDownloadUrl(u, opts.blobStoreId));
  const maxBytes = opts.maxBytes ?? MAX_BACKUP_FILE_BYTES;
  const endpoint = new URL(BACKUP_ACCESS_PATH, opts.appUrl).toString();
  /** Sizes from the last list, for the download timeout. */
  const sizes = new Map<string, number>();

  async function call(body: Record<string, string>): Promise<{ status: number; data: Record<string, unknown> | null }> {
    const raw = JSON.stringify(body);
    // No redirects: a signed request goes to the configured origin only.
    let res: Response;
    try {
      res = await f(endpoint, { method: "POST", headers: { "content-type": "application/json", ...signBackupRequest(opts.key, raw, now()) }, body: raw, redirect: "error", signal: AbortSignal.timeout(opts.apiTimeoutMs ?? API_TIMEOUT_MS) });
    } catch (err) {
      throw new Error(`The backup endpoint could not be reached (${err instanceof Error ? err.name : "error"}): check GTM_PROD_URL and the network.`);
    }
    let data: Record<string, unknown> | null = null;
    try {
      const v: unknown = await res.json();
      if (v && typeof v === "object" && !Array.isArray(v)) data = v as Record<string, unknown>;
    } catch {
      data = null;
    }
    return { status: res.status, data };
  }

  return {
    async put() {
      throw new Error("The Mac never writes to the backup store.");
    },
    async del() {
      throw new Error("The Mac never deletes from the backup store.");
    },
    async list(prefix) {
      if (prefix !== BACKUP_PREFIX) throw new Error("only the backup prefix is listed");
      const { status, data } = await call({ op: "list" });
      if (status !== 200) throw new Error(explain(status, data?.code));
      if (!Array.isArray(data?.backups)) throw new Error("The backup endpoint answered an unexpected list.");
      const out = data.backups.map((b: unknown): StoredBackup => {
        const o = (b ?? {}) as { pathname?: unknown; size?: unknown; uploadedAt?: unknown };
        if (!isBackupPathname(o.pathname) || typeof o.size !== "number" || typeof o.uploadedAt !== "string" || Number.isNaN(Date.parse(o.uploadedAt))) {
          throw new Error("The backup endpoint answered an unexpected list entry.");
        }
        return { pathname: o.pathname, size: o.size, uploadedAt: new Date(o.uploadedAt) };
      });
      for (const b of out) sizes.set(b.pathname, b.size);
      return out;
    },
    async get(pathname) {
      if (!isBackupPathname(pathname)) throw new Error("not a backup pathname");
      const { status, data } = await call({ op: "get", pathname });
      if (status === 404) return null;
      if (status !== 200) throw new Error(explain(status, data?.code));
      if (data?.pathname !== pathname || typeof data.url !== "string") throw new Error("The backup endpoint answered an unexpected download.");
      let url: URL;
      try {
        url = new URL(data.url);
      } catch {
        throw new Error("The backup endpoint answered an invalid download URL.");
      }
      if (!allow(url)) throw new Error("The download URL does not point to the private Blob store: refusing it.");
      const signal = AbortSignal.timeout(downloadTimeoutMs(sizes.get(pathname) ?? maxBytes));
      let res: Response;
      try {
        // No redirects: the bytes come from the store's own host or not at all.
        res = await f(url, { method: "GET", redirect: "error", signal });
      } catch (err) {
        throw new Error(`The download failed (${err instanceof Error ? err.name : "error"}: redirected, timed out or unreachable).`);
      }
      if (res.status === 404) return null;
      if (!res.ok || !res.body) throw new Error(`The download failed (${res.status}).`);
      const declared = Number(res.headers.get("content-length") ?? "0");
      if (declared > maxBytes) {
        await res.body.cancel().catch(() => {});
        throw new Error("The backup in the store is larger than 256 MB: refusing it.");
      }
      return readAll(res.body, maxBytes);
    },
  };
}
