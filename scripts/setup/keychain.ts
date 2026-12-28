// pnpm setup:keychain (setup plan §3.2 phase 4): create the missing random
// secrets directly in Keychain (gtm-app, gtm-backup, gtm-cron-secret,
// gtm-auth-secret, gtm-pre-pii-key, gtm-backup-access-key, the backup key pair) and store the neondb_owner password (copied from the Vercel
// integration variable PGPASSWORD, decision 17/12) from the clipboard
// as gtm-admin, then clear the clipboard. Existing items are never overwritten.
// pnpm setup:keychain --google: only the Google OAuth client (ID, then secret)
// from the clipboard, for "Sign in with Google" (SETUP.md).
import { spawn, execFileSync } from "node:child_process";
import { googleKeychainServices, keychainHas, keychainServices } from "../lib/keychain";
import { ask, requireTty } from "../lib/prompt";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { type BackupTrust, renderTrustFile, setupBackupKey, setupGoogleKeychain, setupKeychain } from "./keychain-core";
import { keychainStore } from "./keychain-write";

/** src/server/backup/trust.ts pins the backup keys just made (public values only); the user commits and deploys it. */
function writeTrust(t: BackupTrust): void {
  const file = path.resolve(import.meta.dirname, "../../src/server/backup/trust.ts");
  writeFileSync(file, renderTrustFile(t));
  console.log(`Pinned the backup keys in ${path.relative(process.cwd(), file)} (encryption key id ${t.encryptionKeyId}): commit it.`);
}

function clearClipboard(): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn("/usr/bin/pbcopy", [], { stdio: ["pipe", "ignore", "ignore"] });
    child.on("error", reject);
    child.on("close", () => resolve());
    child.stdin.end();
  });
}

async function main() {
  if (process.platform !== "darwin") throw new Error("setup:keychain runs on the Mac only.");
  if (process.argv.includes("--blob-token")) {
    // Blob is reached by OIDC now (28/12): there is no static token to store.
    console.log("--blob-token is no longer needed: the Mac reads backups through the app (gtm-backup-access-key, created by pnpm setup:keychain). Nothing changed.");
    return;
  }
  requireTty();
  const common = {
    store: keychainStore(),
    readClipboard: async () => execFileSync("/usr/bin/pbpaste", [], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }),
    clearClipboard,
    ask,
    log: (line: string) => console.log(line),
  };
  const deps = { ...common, services: keychainServices() };
  // --backup-key: only the backup key pair (phase 4 already done);
  // --google: only the Google OAuth client (ID, then secret).
  if (process.argv.slice(2).includes("--google")) {
    const result = await setupGoogleKeychain({ ...common, services: googleKeychainServices() });
    console.log(`Done: ${result.created.length} created, ${result.existing.length} already present. Next: pnpm setup:vercel-env --target production`);
    return;
  }
  if (process.argv.includes("--backup-key")) {
    const r = await setupBackupKey(deps);
    writeTrust(r.trust);
    console.log(`Done: ${r.created.length} created, ${r.existing.length} already present. Next: commit src/server/backup/trust.ts, pnpm setup:vercel-env --target production, deploy.`);
    return;
  }
  const result = await setupKeychain(deps);
  if (result.trust) writeTrust(result.trust);
  console.log(`Done: ${result.created.length} created, ${result.existing.length} already present. Next: pnpm setup:roles --target production`);
  if (!keychainHas(googleKeychainServices().clientSecret)) console.log("Google sign-in is optional: after creating the OAuth client (SETUP.md), run pnpm setup:keychain --google.");
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : "setup:keychain failed.");
  process.exit(1);
});
