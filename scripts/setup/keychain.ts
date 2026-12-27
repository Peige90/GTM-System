// pnpm setup:keychain (setup plan §3.2 phase 4): create the missing random
// secrets directly in Keychain (gtm-app, gtm-backup, gtm-cron-secret,
// gtm-auth-secret) and store the neondb_owner password (copied from the Vercel
// integration variable PGPASSWORD, decision 17/12) from the clipboard
// as gtm-admin, then clear the clipboard. Existing items are never overwritten.
// pnpm setup:keychain --google: only the Google OAuth client (ID, then secret)
// from the clipboard, for "Sign in with Google" (SETUP.md).
import { spawn, execFileSync } from "node:child_process";
import { googleKeychainServices, keychainHas, keychainServices } from "../lib/keychain";
import { ask, requireTty } from "../lib/prompt";
import { setupGoogleKeychain, setupKeychain } from "./keychain-core";
import { keychainStore } from "./keychain-write";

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
  requireTty();
  const common = {
    store: keychainStore(),
    readClipboard: async () => execFileSync("/usr/bin/pbpaste", [], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }),
    clearClipboard,
    ask,
    log: (line: string) => console.log(line),
  };
  if (process.argv.slice(2).includes("--google")) {
    const result = await setupGoogleKeychain({ ...common, services: googleKeychainServices() });
    console.log(`Done: ${result.created.length} created, ${result.existing.length} already present. Next: pnpm setup:vercel-env --target production`);
    return;
  }
  const result = await setupKeychain({ ...common, services: keychainServices() });
  console.log(`Done: ${result.created.length} created, ${result.existing.length} already present. Next: pnpm setup:roles --target production`);
  if (!keychainHas(googleKeychainServices().clientSecret)) console.log("Google sign-in is optional: after creating the OAuth client (SETUP.md), run pnpm setup:keychain --google.");
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : "setup:keychain failed.");
  process.exit(1);
});
