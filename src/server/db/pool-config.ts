// Pure connection-config rules for node-postgres (plan §3.2). No I/O, so the
// rules are unit-tested and shared by the app client and the Mac scripts.
import type { PoolConfig } from "pg";

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1"]);

/** TLS params are removed: in node-postgres they would override the explicit `ssl` object. */
const STRIPPED_PARAMS = new Set(["sslmode", "ssl", "uselibpqcompat"]);
/**
 * The only other params accepted (what Neon URLs carry). Anything else is
 * refused, notably `host`/`hostaddr`/`port`, which pg-connection-string would
 * use instead of the URL host and so bypass the host check.
 */
const ALLOWED_PARAMS = new Set(["channel_binding", "options", "application_name"]);

export function isLocalHost(host: string): boolean {
  return LOCAL_HOSTS.has(host);
}

export type PoolConfigOptions = {
  /** `process.env.VERCEL_ENV`; only `production` may reach a non-local host. */
  vercelEnv: string | undefined;
  max?: number;
};

/**
 * Build a node-postgres `PoolConfig` from a connection URL.
 * - Refuses any host other than localhost/127.0.0.1 unless `vercelEnv === "production"`.
 * - Accepts only allow-listed query params (no `host=` override).
 * - Strips `sslmode` (and friends) from the URL, because connection-string params
 *   override the config object, and passes `ssl: { rejectUnauthorized: true }`
 *   (system CA store) and SCRAM channel binding for every non-local host.
 */
export function buildPoolConfig(connectionString: string | undefined, opts: PoolConfigOptions): PoolConfig {
  if (!connectionString) throw new Error("Database URL is not set.");
  let url: URL;
  try {
    url = new URL(connectionString);
  } catch {
    throw new Error("Database URL is not a valid URL.");
  }
  if (url.protocol !== "postgres:" && url.protocol !== "postgresql:") {
    throw new Error("Database URL must use the postgres:// scheme.");
  }
  const host = url.hostname;
  const local = isLocalHost(host);
  if (!local && opts.vercelEnv !== "production") {
    throw new Error("Refusing to connect to a non-local database host outside Vercel production.");
  }
  for (const name of [...url.searchParams.keys()]) {
    if (STRIPPED_PARAMS.has(name)) url.searchParams.delete(name);
    else if (!ALLOWED_PARAMS.has(name)) throw new Error(`Database URL parameter "${name}" is not allowed.`);
  }
  return {
    connectionString: url.toString(),
    ssl: local ? false : { rejectUnauthorized: true },
    // node-postgres ignores the URL's channel_binding param; this enables
    // SCRAM-SHA-256-PLUS for remote (TLS) hosts. Local test/CI hosts keep plain SCRAM.
    enableChannelBinding: !local,
    max: opts.max ?? 3,
    idleTimeoutMillis: 10_000,
    connectionTimeoutMillis: 10_000,
  };
}
