// pnpm setup:keychain (setup plan §3.2 phase 4): create the missing random
// secrets directly in Keychain (gtm-app, gtm-backup, gtm-cron-secret,
// gtm-auth-secret, gtm-pre-pii-key, the backup key pair) and store the neondb_owner password (copied from the Vercel
// integration variable PGPASSWORD, decision 17/12) from the clipboard
// as gtm-admin, then clear the clipboard. Existing items are never overwritten.
import { spawn, execFileSync } from "node:child_process";
import { keychainServices } from "../lib/keychain";
import { ask, requireTty } from "../lib/prompt";
import { setupBackupKey, setupBlobToken, setupKeychain } from "./keychain-core";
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
  const deps = {
    store: keychainStore(),
    services: keychainServices(),
    readClipboard: async () => execFileSync("/usr/bin/pbpaste", [], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }),
    clearClipboard,
    ask,
    log: (line: string) => console.log(line),
  };
  // --backup-key: only the backup key pair (phase 4 already done); --blob-token: the backup store's token.
  if (process.argv.includes("--blob-token")) {
    const r = await setupBlobToken(deps);
    console.log(`Done: ${r.created.length} created, ${r.existing.length} already present.`);
    return;
  }
  if (process.argv.includes("--backup-key")) {
    const r = await setupBackupKey(deps);
    console.log(`Done: ${r.created.length} created, ${r.existing.length} already present. Next: pnpm setup:vercel-env --target production`);
    return;
  }
  const result = await setupKeychain(deps);
  console.log(`Done: ${result.created.length} created, ${result.existing.length} already present. Next: pnpm setup:roles --target production`);
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : "setup:keychain failed.");
  process.exit(1);
});
