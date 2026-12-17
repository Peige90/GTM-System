// Which database a Mac script talks to (plan §3.2).
//
// Local only for now: GTM_LOCAL_DATABASE_URL, which must point at localhost.
// `--target production` (direct connection, owner password from Keychain,
// never from .env) lands in M0.12; until then it is refused.
import { Pool } from "pg";
import { buildPoolConfig } from "../../src/server/db/pool-config";

export type Target = { kind: "local"; pool: Pool };

/**
 * The app's BETTER_AUTH_SECRET, needed for keyed email hashes (auth_failures).
 * Local: from the environment. Production (M0.12) will read it from Keychain.
 * Fails closed when missing.
 */
export function readHashKey(): string {
  const key = process.env.BETTER_AUTH_SECRET;
  if (!key || key.length < 32) throw new Error("Set BETTER_AUTH_SECRET (the app's value, at least 32 characters).");
  return key;
}

export function readTargetFlag(argv: string[]): string {
  const i = argv.indexOf("--target");
  if (i === -1) return "local";
  const value = argv[i + 1];
  if (!value) throw new Error("--target needs a value (local).");
  return value;
}

export function openTarget(argv: string[] = process.argv.slice(2)): Target {
  const target = readTargetFlag(argv);
  if (target === "production") {
    throw new Error(
      "--target production is not available yet: production access (direct connection, Keychain password) lands in M0.12.",
    );
  }
  if (target !== "local") throw new Error(`Unknown --target "${target}". Use local.`);
  // vercelEnv undefined: buildPoolConfig refuses any non-local host.
  const config = buildPoolConfig(process.env.GTM_LOCAL_DATABASE_URL, { vercelEnv: undefined, max: 1 });
  const pool = new Pool(config);
  pool.on("error", (err) => console.error(`database connection error: ${err.message}`));
  return { kind: "local", pool };
}
