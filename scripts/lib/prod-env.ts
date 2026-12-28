// The one loader for ~/.config/gtm/prod.env (setup plan §3.1, §3.3): the
// NON-secret production coordinates used by every Mac script that talks to
// production (target-db, backup, gate, check-db, setup). Passwords never live
// here; they are in Keychain.
//
// The file must be mode 600 and hold KEY=value lines (`export ` and `#`
// comments allowed). The result is returned as an object and never copied into
// the global process.env; callers pass it to child processes explicitly.
import { closeSync, fstatSync, openSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { GOOGLE_SUB_RE } from "../../src/server/auth/policy";

export const PROD_ENV_KEYS = [
  "GTM_PROD_POOLER_HOST",
  "GTM_PROD_DIRECT_HOST",
  "GTM_PROD_DATABASE",
  "GTM_PROD_OWNER_ROLE",
  "GTM_PROD_URL",
  "GTM_PROD_PG_MAJOR",
] as const;

export type ProdEnv = {
  /** Path of the file these values came from (handed to child processes). */
  file: string;
  poolerHost: string;
  directHost: string;
  database: string;
  ownerRole: string;
  /** Canonical production origin, also BETTER_AUTH_URL. */
  url: string;
  pgMajor: number;
  /**
   * Optional GTM_GOOGLE_ADMIN_SUBS: comma-separated Google account ids (`sub`)
   * that may be linked into an admin whose email is not @gmail.com (pushed as
   * GOOGLE_ADMIN_SUBS by setup:vercel-env). Not secret.
   */
  googleAdminSubs?: string;
  /** How many GTM_GOOGLE_ADMIN_SUBS entries were not Google account ids and were left out (the doctor warns). */
  googleAdminSubsDropped?: number;
  /**
   * Optional GTM_BLOB_STORE_ID: id of the private backup store (Vercel > Storage > the store; not secret), as the
   * Blob SDK forms hosts — without "store_", lowercase. backup:status / backup:pull only download from
   * `<id>.private.blob.vercel-storage.com` and refuse to run without it.
   */
  blobStoreId?: string;
};

/** Store id as the Blob SDK puts it in hosts (normalizeStoreId strips "store_"); lowercase like URL host names. */
export const BLOB_STORE_ID_RE = /^(store_)?[A-Za-z0-9]{8,64}$/;

/** `GTM_PROD_ENV_FILE` lets a parent script hand the same file to a child; default ~/.config/gtm/prod.env. */
export function defaultProdEnvPath(): string {
  return process.env.GTM_PROD_ENV_FILE || path.join(homedir(), ".config", "gtm", "prod.env");
}

export function parseProdEnv(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [i, raw] of text.split(/\r?\n/).entries()) {
    let line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    if (line.startsWith("export ")) line = line.slice("export ".length).trim();
    const eq = line.indexOf("=");
    if (eq <= 0) throw new Error(`prod.env line ${i + 1} is not KEY=value.`);
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (/^(["']).*\1$/.test(value)) value = value.slice(1, -1);
    if (!/^[A-Z][A-Z0-9_]*$/.test(key)) throw new Error(`prod.env line ${i + 1}: invalid key.`);
    out[key] = value;
  }
  return out;
}

const HOST_RE = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;
const IDENT_RE = /^[A-Za-z_][A-Za-z0-9_]{0,62}$/;

export function validateProdEnv(values: Record<string, string>, file: string): ProdEnv {
  const missing = PROD_ENV_KEYS.filter((k) => !values[k]);
  if (missing.length) throw new Error(`prod.env is missing ${missing.join(", ")} (see SETUP.md phase 2).`);
  const v = (k: (typeof PROD_ENV_KEYS)[number]) => values[k]!;
  for (const k of ["GTM_PROD_POOLER_HOST", "GTM_PROD_DIRECT_HOST"] as const) {
    if (!HOST_RE.test(v(k))) throw new Error(`${k} is not a host name.`);
    if (!v(k).endsWith(".neon.tech")) throw new Error(`${k} must be a Neon host (ends with .neon.tech).`);
  }
  if (!v("GTM_PROD_POOLER_HOST").includes("-pooler")) {
    throw new Error("GTM_PROD_POOLER_HOST must be the pooled host (contains -pooler).");
  }
  if (v("GTM_PROD_DIRECT_HOST").includes("-pooler")) {
    throw new Error("GTM_PROD_DIRECT_HOST must be the direct host (no -pooler).");
  }
  for (const k of ["GTM_PROD_DATABASE", "GTM_PROD_OWNER_ROLE"] as const) {
    if (!IDENT_RE.test(v(k))) throw new Error(`${k} must be a plain identifier.`);
  }
  let url: URL;
  try {
    url = new URL(v("GTM_PROD_URL"));
  } catch {
    throw new Error("GTM_PROD_URL is not a URL.");
  }
  if (url.protocol !== "https:" || url.pathname !== "/" || url.search || url.hash || url.username) {
    throw new Error("GTM_PROD_URL must be an https origin, e.g. https://gtm.example.com");
  }
  const pgMajor = Number(v("GTM_PROD_PG_MAJOR"));
  if (!Number.isInteger(pgMajor) || pgMajor < 14 || pgMajor > 40) throw new Error("GTM_PROD_PG_MAJOR must be a Postgres major version, e.g. 17.");
  // Same rule as the app (parseGoogleAdminSubs): entries that are not ids are dropped, and counted.
  const entries = (values.GTM_GOOGLE_ADMIN_SUBS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  const subs = entries.filter((s) => GOOGLE_SUB_RE.test(s)).join(",");
  const dropped = entries.filter((s) => !GOOGLE_SUB_RE.test(s)).length;
  const rawStore = values.GTM_BLOB_STORE_ID?.trim();
  if (rawStore && !BLOB_STORE_ID_RE.test(rawStore)) throw new Error("GTM_BLOB_STORE_ID must be the backup store id (store_… or its letters and digits).");
  return {
    file,
    poolerHost: v("GTM_PROD_POOLER_HOST"),
    directHost: v("GTM_PROD_DIRECT_HOST"),
    database: v("GTM_PROD_DATABASE"),
    ownerRole: v("GTM_PROD_OWNER_ROLE"),
    url: url.origin,
    pgMajor,
    ...(subs ? { googleAdminSubs: subs } : {}),
    ...(dropped ? { googleAdminSubsDropped: dropped } : {}),
    ...(rawStore ? { blobStoreId: rawStore.replace(/^store_/, "").toLowerCase() } : {}),
  };
}

/**
 * Load and validate prod.env. The file is opened once and the checks run on
 * that handle (fstat), so it cannot be swapped between check and read. Refuses
 * a missing file, a file not owned by this user, a mode other than 600,
 * missing keys and wrong hosts. `uid` is injectable for tests.
 */
export function loadProdEnv(file: string = defaultProdEnvPath(), opts: { uid?: number } = {}): ProdEnv {
  let fd: number;
  try {
    fd = openSync(file, "r");
  } catch {
    throw new Error(`${file} not found. Create it from the template in SETUP.md (phase 2).`);
  }
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) throw new Error(`${file} is not a regular file.`);
    const uid = opts.uid ?? process.getuid?.();
    if (uid !== undefined && st.uid !== uid) throw new Error(`${file} must be owned by you (uid ${uid}); it belongs to uid ${st.uid}.`);
    const mode = st.mode & 0o777;
    if (mode !== 0o600) throw new Error(`${file} must have mode 600 (it is ${mode.toString(8)}). Run: chmod 600 ${file}`);
    return validateProdEnv(parseProdEnv(readFileSync(fd, "utf8")), file);
  } finally {
    closeSync(fd);
  }
}

/** Minimal environment for a child script that must see the same prod.env (no other variables leak through). */
export function childEnvFor(env: ProdEnv, extra: Record<string, string | undefined> = {}): NodeJS.ProcessEnv {
  return { PATH: process.env.PATH, HOME: process.env.HOME, GTM_PROD_ENV_FILE: env.file, ...extra } as unknown as NodeJS.ProcessEnv;
}
