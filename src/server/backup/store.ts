// Where encrypted backups live (user decision 27/12): a private Vercel Blob store,
// separate from anything else, connected to the project in Production only. The app
// only ever touches pathnames under BACKUP_PREFIX that match BACKUP_NAME_RE; one
// file per UTC day, never overwritten. Retention keeps the 14 newest daily files and
// the newest file of each of the 8 ISO weeks before those; nothing else is ever deleted.
// `memoryStore` is the same interface for tests (no network).
import { del, get, list, put } from "@vercel/blob";

export type StoredBackup = { pathname: string; size: number; uploadedAt: Date };

export interface BackupStore {
  /** Creates `pathname`; fails if it already exists (no overwrite). */
  put(pathname: string, bytes: Uint8Array): Promise<void>;
  get(pathname: string): Promise<Uint8Array | null>;
  list(prefix: string): Promise<StoredBackup[]>;
  del(pathnames: readonly string[]): Promise<void>;
}

export const BACKUP_PREFIX = "gtm-backups/";
export const BACKUP_NAME_RE = /^gtm-backups\/gtm-(\d{4}-\d{2}-\d{2})\.gtmbak$/;
export const RETENTION = { daily: 14, weekly: 8 } as const;

/** `gtm-backups/gtm-YYYY-MM-DD.gtmbak` for the UTC date of `at`. */
export function backupPathname(at: Date): string {
  return `${BACKUP_PREFIX}gtm-${at.toISOString().slice(0, 10)}.gtmbak`;
}

/** ISO year-week of a YYYY-MM-DD date. */
function isoWeek(date: string): string {
  const d = new Date(`${date}T00:00:00Z`);
  const day = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - day + 3);
  const year = d.getUTCFullYear();
  const jan4 = new Date(Date.UTC(year, 0, 4));
  const week = 1 + Math.round(((d.getTime() - jan4.getTime()) / 86_400_000 - 3 + ((jan4.getUTCDay() + 6) % 7)) / 7);
  return `${year}-W${String(week).padStart(2, "0")}`;
}

/** Which backup files to keep and which to delete. Pathnames that are not backup names are never touched. */
export function retentionPlan(pathnames: readonly string[], keep: { daily: number; weekly: number } = RETENTION): { keep: string[]; delete: string[] } {
  const dated = pathnames.flatMap((p) => {
    const m = BACKUP_NAME_RE.exec(p);
    return m ? [{ p, date: m[1]! }] : [];
  });
  dated.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
  const kept = new Set(dated.slice(0, keep.daily).map((x) => x.p));
  // Weekly copies come from the files older than the daily window (so 8 weeks are added on top of the 14 days).
  const weeks = new Set<string>();
  for (const x of dated.slice(keep.daily)) {
    const w = isoWeek(x.date);
    if (weeks.has(w)) continue;
    if (weeks.size >= keep.weekly) break;
    weeks.add(w);
    kept.add(x.p);
  }
  return { keep: dated.filter((x) => kept.has(x.p)).map((x) => x.p), delete: dated.filter((x) => !kept.has(x.p)).map((x) => x.p) };
}

/** In-memory store with the same semantics (tests, drills). */
export function memoryStore(): BackupStore & { files: Map<string, { bytes: Uint8Array; uploadedAt: Date }> } {
  const files = new Map<string, { bytes: Uint8Array; uploadedAt: Date }>();
  return {
    files,
    async put(pathname, bytes) {
      if (files.has(pathname)) throw new Error(`${pathname} already exists`);
      files.set(pathname, { bytes: new Uint8Array(bytes), uploadedAt: new Date() });
    },
    async get(pathname) {
      return files.get(pathname)?.bytes ?? null;
    },
    async list(prefix) {
      return [...files].filter(([p]) => p.startsWith(prefix)).map(([pathname, f]) => ({ pathname, size: f.bytes.byteLength, uploadedAt: f.uploadedAt }));
    },
    async del(pathnames) {
      for (const p of pathnames) files.delete(p);
    },
  };
}

async function readAll(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  const reader = stream.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

/**
 * The private Vercel Blob store. `token`: BLOB_READ_WRITE_TOKEN of the backup store (on Vercel from the
 * project's store connection; on the Mac from Keychain gtm-blob-token). Only BACKUP_PREFIX names are accepted.
 */
export function blobStore(opts: { token?: string } = {}): BackupStore {
  const token = opts.token;
  const own = (p: string) => {
    if (!BACKUP_NAME_RE.test(p)) throw new Error("not a backup pathname");
    return p;
  };
  return {
    async put(pathname, bytes) {
      await put(own(pathname), Buffer.from(bytes), { access: "private", addRandomSuffix: false, allowOverwrite: false, contentType: "application/octet-stream", token });
    },
    async get(pathname) {
      const r = await get(own(pathname), { access: "private", useCache: false, token });
      if (!r || r.statusCode !== 200) return null;
      return readAll(r.stream);
    },
    async list(prefix) {
      if (prefix !== BACKUP_PREFIX) throw new Error("only the backup prefix is listed");
      const out: StoredBackup[] = [];
      let cursor: string | undefined;
      do {
        const page = await list({ prefix, cursor, limit: 1000, token });
        out.push(...page.blobs.map((b) => ({ pathname: b.pathname, size: b.size, uploadedAt: b.uploadedAt })));
        cursor = page.hasMore ? page.cursor : undefined;
      } while (cursor);
      return out;
    },
    async del(pathnames) {
      if (pathnames.length) await del(pathnames.map(own), { token });
    },
  };
}
