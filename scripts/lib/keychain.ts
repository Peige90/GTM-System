// macOS Keychain access for Mac-only scripts (plan U8, setup plan §3.1).
// Passwords never come from argv, .env files or logs. Items use account "gtm";
// the service prefix is injectable (GTM_KEYCHAIN_PREFIX, default "gtm-") so
// tests use "gtm-test-" items in a throwaway keychain file.
import { execFileSync } from "node:child_process";

export const SECURITY_BIN = "/usr/bin/security";
export const KEYCHAIN_ACCOUNT = "gtm";
export const DEFAULT_PREFIX = "gtm-";

/** Path of a keychain file; omitted = the user's default keychain search list. */
export type KeychainOptions = { keychain?: string };

export function keychainPrefix(): string {
  return process.env.GTM_KEYCHAIN_PREFIX ?? DEFAULT_PREFIX;
}

export function keychainServices(prefix: string = keychainPrefix()) {
  return {
    /** Database owner role (neondb_owner). ACL: asks on every read. */
    admin: `${prefix}admin`,
    app: `${prefix}app`,
    backup: `${prefix}backup`,
    /** BETTER_AUTH_SECRET (also the HMAC key of auth_failures). ACL: asks on every read. */
    authSecret: `${prefix}auth-secret`,
    cronSecret: `${prefix}cron-secret`,
    /** HMAC key of the check:db --pre-pii PASS record (G6; scripts/lib/pre-pii.ts). Mac only, never on Vercel. ACL: asks on every read. */
    prePiiKey: `${prefix}pre-pii-key`,
    /** Backup decryption key, base64 PKCS#8 RSA-4096 (pnpm setup:keychain --backup-key). Mac only. ACL: asks on every read. */
    backupPrivateKey: `${prefix}backup-private-key`,
    /** Its public half, base64 SPKI (not secret; pushed to Vercel as GTM_BACKUP_PUBLIC_KEY). */
    backupPublicKey: `${prefix}backup-public-key`,
    /** BACKUP_ACCESS_KEY: signs pnpm backup:status / backup:pull requests to POST /api/backup/access (pushed to Vercel). ACL: asks on every read. */
    backupAccessKey: `${prefix}backup-access-key`,
    /** Ed25519 signing key of the daily cron (pushed to Vercel as GTM_BACKUP_SIGNING_KEY). ACL: asks on every read. */
    backupCronSigningKey: `${prefix}backup-cron-signing-key`,
    /** Its verify key (not secret; pinned in src/server/backup/trust.ts). */
    backupCronVerifyKey: `${prefix}backup-cron-verify-key`,
    /** Ed25519 signing key of pnpm backup:now (never leaves this Mac). ACL: asks on every read. */
    backupMacSigningKey: `${prefix}backup-mac-signing-key`,
    /** Its verify key (not secret; pinned in src/server/backup/trust.ts). */
    backupMacVerifyKey: `${prefix}backup-mac-verify-key`,
  } as const;
}

export type KeychainServices = ReturnType<typeof keychainServices>;

/**
 * Google OAuth client for "Sign in with Google" (optional, user decision 27/12;
 * stored by `pnpm setup:keychain --google`). The client ID is not secret; the
 * client secret asks on every read.
 */
export function googleKeychainServices(prefix: string = keychainPrefix()) {
  return {
    clientId: `${prefix}google-client-id`,
    clientSecret: `${prefix}google-client-secret`,
  } as const;
}

export type GoogleKeychainServices = ReturnType<typeof googleKeychainServices>;

/** Production items always carry the default prefix. */
export const KEYCHAIN = keychainServices(DEFAULT_PREFIX);

/** Every `--target production` command refuses a non-default prefix, so test items are never used by mistake. */
export function assertProductionPrefix(prefix: string = keychainPrefix()): void {
  if (prefix !== DEFAULT_PREFIX) {
    throw new Error(`GTM_KEYCHAIN_PREFIX is "${prefix}": production commands only use the default "${DEFAULT_PREFIX}" items. Unset it.`);
  }
}

function keychainArgs(opts: KeychainOptions): string[] {
  return opts.keychain ? [opts.keychain] : [];
}

export function keychainPassword(service: string, opts: KeychainOptions = {}): string {
  if (process.platform !== "darwin") throw new Error("Keychain access only works on macOS.");
  try {
    return execFileSync(SECURITY_BIN, ["find-generic-password", "-a", KEYCHAIN_ACCOUNT, "-s", service, "-w", ...keychainArgs(opts)], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).replace(/\n$/, "");
  } catch {
    throw new Error(`No Keychain item "${service}" (or access was denied). Run pnpm setup:keychain (SETUP.md phase 4).`);
  }
}

/** Whether an item exists. Reads attributes only, never the secret, so it never asks for access. */
export function keychainHas(service: string, opts: KeychainOptions = {}): boolean {
  if (process.platform !== "darwin") return false;
  try {
    execFileSync(SECURITY_BIN, ["find-generic-password", "-a", KEYCHAIN_ACCOUNT, "-s", service, ...keychainArgs(opts)], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

export function pgUrl(user: string, password: string, host: string, database: string): string {
  const u = new URL(`postgres://${host}/${database}`);
  u.username = user;
  u.password = password;
  return u.toString();
}
