// The Mac's view of the private backup store (28/12: Blob by OIDC, no static token). A BackupStore over
// POST /api/backup/access at GTM_PROD_URL, each request signed with Keychain gtm-backup-access-key:
// `list` returns the backup names; `get` asks for a presigned GET URL (10 minutes) and downloads the
// file from the Blob host itself with the 256 MB cap, read as a stream. `put` and `del` always throw:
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
  fetch?: typeof fetch;
  now?: () => number;
  /** Where a presigned URL may point (default: https on *.private.blob.vercel-storage.com). */
  allowDownload?: (url: URL) => boolean;
};

/** A presigned GET of the private store: https, a *.private.blob.vercel-storage.com host, no credentials in the URL. */
export function isBlobDownloadUrl(url: URL): boolean {
  return url.protocol === "https:" && url.hostname.endsWith(".private.blob.vercel-storage.com") && !url.username && !url.password;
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
  const allow = opts.allowDownload ?? isBlobDownloadUrl;
  const endpoint = new URL(BACKUP_ACCESS_PATH, opts.appUrl).toString();

  async function call(body: Record<string, string>): Promise<{ status: number; data: Record<string, unknown> | null }> {
    const raw = JSON.stringify(body);
    // No redirects: a signed request goes to the configured origin only.
    const res = await f(endpoint, { method: "POST", headers: { "content-type": "application/json", ...signBackupRequest(opts.key, raw, now()) }, body: raw, redirect: "error" });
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
      return data.backups.map((b: unknown): StoredBackup => {
        const o = (b ?? {}) as { pathname?: unknown; size?: unknown; uploadedAt?: unknown };
        if (!isBackupPathname(o.pathname) || typeof o.size !== "number" || typeof o.uploadedAt !== "string" || Number.isNaN(Date.parse(o.uploadedAt))) {
          throw new Error("The backup endpoint answered an unexpected list entry.");
        }
        return { pathname: o.pathname, size: o.size, uploadedAt: new Date(o.uploadedAt) };
      });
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
      const res = await f(url, { method: "GET" });
      if (res.url && !allow(new URL(res.url))) throw new Error("The download was redirected away from the private Blob store: refusing it.");
      if (res.status === 404) return null;
      if (!res.ok || !res.body) throw new Error(`The download failed (${res.status}).`);
      const declared = Number(res.headers.get("content-length") ?? "0");
      if (declared > MAX_BACKUP_FILE_BYTES) {
        await res.body.cancel().catch(() => {});
        throw new Error("The backup in the store is larger than 256 MB: refusing it.");
      }
      return readAll(res.body);
    },
  };
}
