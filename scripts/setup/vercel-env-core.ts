// Core of `pnpm setup:vercel-env` (setup plan §3.2 phase 5, §3.3): push the
// Production variables with the pinned Vercel CLI. Values go to the child's
// stdin with no trailing newline, never into argv. Flags checked against
// `vercel env add --help` of the pinned version (69.2.0): --environment,
// --type config|secret, --force, --yes.
import { spawn as nodeSpawn } from "node:child_process";
import path from "node:path";
import type { ProdEnv } from "../lib/prod-env";
import { pgUrl } from "../lib/keychain";

/**
 * Pinned Vercel CLI, installed in tools/vercel-cli with its own lockfile (integrity
 * hashes for every dependency). Never installed by the app, CI or Vercel builds:
 * its dependency tree carries audit findings that must not reach the app.
 * `--cwd` keeps `.vercel/` (the project link) at the repo root.
 */
export const VERCEL_CLI_VERSION = "69.2.0";
const REPO_ROOT = path.resolve(import.meta.dirname, "../..");
export const VERCEL_CLI_DIR = path.join(REPO_ROOT, "tools/vercel-cli");
export const VERCEL_BASE = ["--silent", "--dir", VERCEL_CLI_DIR, "--ignore-workspace", "exec", "vercel", "--cwd", REPO_ROOT] as const;

export type EnvVar = { name: string; value: string; type: "secret" | "config" };

type Child = {
  stdin: { end: (chunk: string) => void } | null;
  stdout: { on: (ev: "data", cb: (d: unknown) => void) => void } | null;
  stderr: { on: (ev: "data", cb: (d: unknown) => void) => void } | null;
  on(ev: "close", cb: (code: number | null) => void): void;
  on(ev: "error", cb: (err: Error) => void): void;
};
export type SpawnFn = (cmd: string, args: string[], opts: { stdio: ["pipe", "pipe", "pipe"]; env?: NodeJS.ProcessEnv }) => Child;

export const PRODUCTION_VAR_NAMES = [
  "APP_DATABASE_URL",
  "BETTER_AUTH_SECRET",
  "CRON_SECRET",
  "BETTER_AUTH_URL",
  "APP_TIMEZONE",
  "ENABLE_EXPERIMENTAL_COREPACK",
  // Daily backup (user decision 27/12): read-only role on the direct host, and the public key only.
  "GTM_BACKUP_DATABASE_URL",
  "GTM_BACKUP_PUBLIC_KEY",
  // Ed25519 key the cron signs each backup with (G6 security S1); its verify key is pinned in the repo.
  "GTM_BACKUP_SIGNING_KEY",
  // HMAC key of POST /api/backup/access (28/12): the Mac reads backups through the app, Blob by OIDC.
  "BACKUP_ACCESS_KEY",
] as const;

/** gtm_backup on the direct host, channel binding required (the app's pool-config adds TLS verify). */
export function backupUrl(env: ProdEnv, password: string): string {
  const u = new URL(pgUrl("gtm_backup", password, env.directHost, env.database));
  u.searchParams.set("channel_binding", "require");
  return u.toString();
}

export function buildProductionVars(
  env: ProdEnv,
  secrets: { appPassword: string; authSecret: string; cronSecret: string; backupPassword: string; backupPublicKey: string; backupSigningKey: string; backupAccessKey: string },
  opts: { direct: boolean },
): EnvVar[] {
  const host = opts.direct ? env.directHost : env.poolerHost;
  // channel_binding=require documents the intent (and binds libpq-based tools);
  // the app's pool-config enables SCRAM-SHA-256-PLUS for remote hosts itself.
  const appUrl = new URL(pgUrl("gtm_app", secrets.appPassword, host, env.database));
  appUrl.searchParams.set("channel_binding", "require");
  return [
    { name: "APP_DATABASE_URL", value: appUrl.toString(), type: "secret" },
    { name: "BETTER_AUTH_SECRET", value: secrets.authSecret, type: "secret" },
    { name: "CRON_SECRET", value: secrets.cronSecret, type: "secret" },
    { name: "BETTER_AUTH_URL", value: env.url, type: "config" },
    { name: "APP_TIMEZONE", value: "Asia/Ho_Chi_Minh", type: "config" },
    // package.json pins pnpm@12 via "packageManager"; corepack makes Vercel use it.
    { name: "ENABLE_EXPERIMENTAL_COREPACK", value: "1", type: "config" },
    // The backup reads one snapshot in a long transaction: always the DIRECT host, never the pooler.
    { name: "GTM_BACKUP_DATABASE_URL", value: backupUrl(env, secrets.backupPassword), type: "secret" },
    { name: "GTM_BACKUP_PUBLIC_KEY", value: secrets.backupPublicKey, type: "config" },
    { name: "GTM_BACKUP_SIGNING_KEY", value: secrets.backupSigningKey, type: "secret" },
    { name: "BACKUP_ACCESS_KEY", value: secrets.backupAccessKey, type: "secret" },
  ];
}

/** "Sign in with Google" (optional): pushed only when both Keychain items exist; without them the app hides the button. */
export const GOOGLE_VAR_NAMES = ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET"] as const;

export function buildGoogleVars(google: { clientId: string; clientSecret: string; adminSubs?: string }): EnvVar[] {
  return [
    { name: "GOOGLE_CLIENT_ID", value: google.clientId, type: "config" },
    { name: "GOOGLE_CLIENT_SECRET", value: google.clientSecret, type: "secret" },
    // Optional allowlist for linking Google into a non-@gmail.com admin (prod.env GTM_GOOGLE_ADMIN_SUBS).
    ...(google.adminSubs ? [{ name: "GOOGLE_ADMIN_SUBS", value: google.adminSubs, type: "config" as const }] : []),
  ];
}

function run(spawnFn: SpawnFn, args: string[], stdin: string, secret?: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawnFn("pnpm", args, { stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    let err = "";
    child.stdout?.on("data", (d) => (out += String(d)));
    child.stderr?.on("data", (d) => (err += String(d)));
    child.on("error", () => reject(new Error("Could not run pnpm.")));
    child.on("close", (code) => {
      if (code === 0) return resolve(out);
      const scrub = (s: string) => (secret ? s.split(secret).join("[redacted]") : s);
      reject(new Error(`vercel ${args.slice(VERCEL_BASE.length, VERCEL_BASE.length + 3).join(" ")} failed (exit ${code}): ${scrub(err).trim().slice(-300)}`));
    });
    child.stdin?.end(stdin);
  });
}

/** `vercel env add NAME --environment production --type T --force --yes`, value on stdin without a newline. */
export async function addProductionVar(v: EnvVar, spawnFn: SpawnFn = nodeSpawn as unknown as SpawnFn): Promise<void> {
  if (!/^[A-Z][A-Z0-9_]*$/.test(v.name)) throw new Error("invalid variable name");
  if (!v.value || /[\r\n]/.test(v.value)) throw new Error(`${v.name}: refusing an empty value or one with a newline.`);
  const args = [...VERCEL_BASE, "env", "add", v.name, "--environment", "production", "--type", v.type, "--force", "--yes"];
  await run(spawnFn, args, v.value, v.value);
}

/** `vercel env ls --json` output (values are dropped by the parser in checks.ts). */
export function listVercelEnv(spawnFn: SpawnFn = nodeSpawn as unknown as SpawnFn): Promise<string> {
  return run(spawnFn, [...VERCEL_BASE, "env", "ls", "--json"], "");
}
