// macOS Keychain access for Mac-only scripts (plan U8). Passwords never come
// from argv, .env files or logs.
import { execFileSync } from "node:child_process";

export const KEYCHAIN = { admin: "gtm-admin", app: "gtm-app", backup: "gtm-backup" } as const;

export function keychainPassword(service: string): string {
  if (process.platform !== "darwin") throw new Error("Keychain access only works on macOS.");
  try {
    return execFileSync("security", ["find-generic-password", "-s", service, "-w"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trimEnd();
  } catch {
    throw new Error(`No Keychain item "${service}". Add it first (plan U8).`);
  }
}

/** Non-secret production coordinates, from the environment of the Mac shell. */
export function productionHosts() {
  const need = (k: string) => {
    const v = process.env[k];
    if (!v) throw new Error(`Set ${k} (non-secret; see README "Production from the Mac").`);
    return v;
  };
  return {
    poolerHost: need("GTM_PROD_POOLER_HOST"),
    directHost: need("GTM_PROD_DIRECT_HOST"),
    database: need("GTM_PROD_DATABASE"),
    ownerRole: need("GTM_PROD_OWNER_ROLE"),
  };
}

export function pgUrl(user: string, password: string, host: string, database: string): string {
  const u = new URL(`postgres://${host}/${database}`);
  u.username = user;
  u.password = password;
  return u.toString();
}
