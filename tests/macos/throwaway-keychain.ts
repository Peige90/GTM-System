// A throwaway keychain file per test file (never the login keychain, never in
// the search list). Its password goes to `security -i` on stdin, not argv.
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { SECURITY_BIN } from "../../scripts/lib/keychain";
import { quoteForSecurity } from "../../scripts/setup/keychain-write";

function securityStdin(command: string): void {
  const r = spawnSync(SECURITY_BIN, ["-i"], { input: command + "\n", encoding: "utf8", timeout: 15_000 });
  if (r.status !== 0) throw new Error(`security -i failed (exit ${r.status})`);
}

export function throwawayKeychain(): { file: string; cleanup: () => void } {
  if (process.platform !== "darwin") throw new Error("macOS-only test project: run pnpm test:macos on the Mac.");
  const dir = mkdtempSync(path.join(tmpdir(), "gtm-kc-"));
  const file = path.join(dir, "gtm-test.keychain-db");
  const pw = quoteForSecurity(randomBytes(16).toString("hex"));
  securityStdin(`create-keychain -p ${pw} ${quoteForSecurity(file)}`);
  securityStdin(`unlock-keychain -p ${pw} ${quoteForSecurity(file)}`);
  // No auto-lock during the test run.
  spawnSync(SECURITY_BIN, ["set-keychain-settings", file]);
  const searchList = spawnSync(SECURITY_BIN, ["list-keychains", "-d", "user"], { encoding: "utf8" }).stdout;
  if (searchList.includes(file)) throw new Error("throwaway keychain landed in the search list");
  return {
    file,
    cleanup: () => {
      spawnSync(SECURITY_BIN, ["delete-keychain", file]);
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

/** `security dump-keychain -a <file>`: attributes and ACLs, no secrets, no dialog. */
export function dumpAcl(file: string): string {
  return spawnSync(SECURITY_BIN, ["dump-keychain", "-a", file], { encoding: "utf8", timeout: 15_000 }).stdout;
}
