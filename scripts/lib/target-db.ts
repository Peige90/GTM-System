// Which database a Mac script talks to (plan §3.2, setup plan §3.3).
//
//   local (default)        GTM_LOCAL_DATABASE_URL, which must point at localhost.
//   --target production    direct (non-pooler) host from ~/.config/gtm/prod.env,
//                          owner role, password from Keychain "gtm-admin",
//                          TLS verify-full. Never reads .env files.
import { Pool, type PoolConfig } from "pg";
import { buildPoolConfig } from "../../src/server/db/pool-config";
import { KEYCHAIN, assertProductionPrefix, keychainPassword } from "./keychain";
import { type ProdEnv, loadProdEnv } from "./prod-env";

export type Target =
  | { kind: "local"; pool: Pool; database: string }
  | { kind: "production"; pool: Pool; database: string; env: ProdEnv };

export type TargetDeps = {
  /** prod.env path (tests); default ~/.config/gtm/prod.env. */
  prodEnvFile?: string;
  /** Keychain lookup (tests inject a fake); default: the user's keychain. */
  secret?: (service: string) => string;
  /** Keychain service prefix in use; production refuses anything but the default. */
  prefix?: string;
};

export function readTargetFlag(argv: string[]): "local" | "production" {
  const i = argv.indexOf("--target");
  if (i === -1) return "local";
  const value = argv[i + 1];
  if (value === "local" || value === "production") return value;
  throw new Error(`--target needs a value: local or production.`);
}

/** TLS verify-full against the system CA store, with SNI = the host (Neon routes by SNI). */
export function productionPoolConfig(env: ProdEnv, user: string, password: string, host = env.directHost): PoolConfig {
  return {
    host,
    port: 5432,
    user,
    password,
    database: env.database,
    ssl: { rejectUnauthorized: true, servername: host },
    // SCRAM-SHA-256-PLUS: the password exchange is bound to this TLS session.
    enableChannelBinding: true,
    max: 1,
    idleTimeoutMillis: 10_000,
    connectionTimeoutMillis: 15_000,
  };
}

export function openTarget(argv: string[] = process.argv.slice(2), deps: TargetDeps = {}): Target {
  const target = readTargetFlag(argv);
  if (target === "production") {
    assertProductionPrefix(deps.prefix);
    const env = loadProdEnv(deps.prodEnvFile);
    const password = (deps.secret ?? keychainPassword)(KEYCHAIN.admin);
    const pool = new Pool(productionPoolConfig(env, env.ownerRole, password));
    pool.on("error", (err) => console.error(`database connection error: ${err.message}`));
    return { kind: "production", pool, database: env.database, env };
  }
  // vercelEnv undefined: buildPoolConfig refuses any non-local host.
  const config = buildPoolConfig(process.env.GTM_LOCAL_DATABASE_URL, { vercelEnv: undefined, max: 1 });
  const pool = new Pool(config);
  pool.on("error", (err) => console.error(`database connection error: ${err.message}`));
  const database = decodeURIComponent(new URL(process.env.GTM_LOCAL_DATABASE_URL!).pathname.slice(1));
  return { kind: "local", pool, database };
}

/**
 * The app's BETTER_AUTH_SECRET, the key of the email hashes in auth_failures.
 * Local: from the environment. Production: Keychain "gtm-auth-secret" (macOS
 * asks for permission on each read). Fails closed when missing or short.
 */
export function readHashKey(kind: Target["kind"] = "local", deps: Pick<TargetDeps, "secret"> = {}): string {
  const key = kind === "production" ? (deps.secret ?? keychainPassword)(KEYCHAIN.authSecret) : process.env.BETTER_AUTH_SECRET;
  if (!key || key.length < 32) {
    throw new Error(
      kind === "production"
        ? "Keychain item gtm-auth-secret is missing or shorter than 32 characters (SETUP.md phase 4)."
        : "Set BETTER_AUTH_SECRET (the app's value, at least 32 characters).",
    );
  }
  return key;
}
