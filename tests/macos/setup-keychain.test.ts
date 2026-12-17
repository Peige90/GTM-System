// setup:keychain core against a throwaway keychain with "gtm-test-" items and
// a fake clipboard (the real clipboard is never touched).
import { randomBytes } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { keychainPassword, keychainServices } from "../../scripts/lib/keychain";
import { parseDecryptAcl } from "../../scripts/setup/checks";
import { type KeychainSetupDeps, setupKeychain } from "../../scripts/setup/keychain-core";
import { keychainStore } from "../../scripts/setup/keychain-write";
import { meetsPolicy } from "../../scripts/setup/password";
import { dumpAcl, throwawayKeychain } from "./throwaway-keychain";

const kc = throwawayKeychain();
afterAll(() => kc.cleanup());

function deps(services: ReturnType<typeof keychainServices>, clipboard: string, answer = "yes") {
  const log: string[] = [];
  const calls = { read: 0, clear: 0 };
  const d: KeychainSetupDeps = {
    store: keychainStore({ keychain: kc.file }),
    services,
    readClipboard: async () => {
      calls.read++;
      return clipboard;
    },
    clearClipboard: async () => {
      calls.clear++;
    },
    ask: async (q) => (q.includes("Type yes") ? answer : ""),
    log: (l) => log.push(l),
  };
  return { d, log, calls };
}

describe("setup:keychain", () => {
  it("creates the four secrets and stores the owner password from the clipboard, then clears it", async () => {
    const services = keychainServices(`gtm-test-${randomBytes(3).toString("hex")}-`);
    const owner = `npg_MARKowner${randomBytes(10).toString("hex")}`;
    const { d, log, calls } = deps(services, `${owner}\n`);
    const r = await setupKeychain(d);
    expect(r.created.sort()).toEqual(Object.values(services).sort());
    expect(calls).toEqual({ read: 1, clear: 1 });
    // Silent items are readable without a dialog and meet the policy.
    expect(meetsPolicy(keychainPassword(services.app, { keychain: kc.file }))).toBe(true);
    expect(meetsPolicy(keychainPassword(services.backup, { keychain: kc.file }))).toBe(true);
    expect(meetsPolicy(keychainPassword(services.cronSecret, { keychain: kc.file }), 48)).toBe(true);
    // admin and auth-secret ask on every read: check the ACL, do not read them (that opens a dialog).
    const acl = parseDecryptAcl(dumpAcl(kc.file), [services.admin, services.authSecret, services.app]);
    expect(acl).toEqual({ [services.admin]: [], [services.authSecret]: [], [services.app]: ["/usr/bin/security"] });
    expect(log.join("\n")).not.toContain(owner);

    // Re-run: nothing overwritten, clipboard untouched.
    const appBefore = keychainPassword(services.app, { keychain: kc.file });
    const again = deps(services, "SHOULD-NOT-BE-READ");
    const r2 = await setupKeychain(again.d);
    expect(r2.created).toEqual([]);
    expect(r2.existing.sort()).toEqual(Object.values(services).sort());
    expect(again.calls).toEqual({ read: 0, clear: 0 });
    expect(keychainPassword(services.app, { keychain: kc.file })).toBe(appBefore);
  });

  it("requires the phase 0 confirmation before reading the clipboard", async () => {
    const services = keychainServices(`gtm-test-${randomBytes(3).toString("hex")}-`);
    const { d, calls } = deps(services, "MARKwhatever123456", "no");
    await expect(setupKeychain(d)).rejects.toThrow(/phase 0/);
    expect(calls.read).toBe(0);
    expect(await d.store.has(services.admin)).toBe(false);
  });

  it.each([
    ["too short", "short"],
    ["a space", "MARKabcdef ghijkl"],
    ["other characters", "MARKabc-def!ghijkl"],
    ["a sentence", "Here is my password: npg_abcdefghijkl"],
  ])("clears the clipboard and stores nothing when it holds %s", async (_what, clip) => {
    const services = keychainServices(`gtm-test-${randomBytes(3).toString("hex")}-`);
    const { d, calls } = deps(services, clip);
    const err = (await setupKeychain(d).catch((e: Error) => e)) as Error;
    expect(err.message).toMatch(/clipboard was cleared/);
    expect(err.message).not.toContain(clip);
    expect(calls).toEqual({ read: 1, clear: 1 });
    expect(await d.store.has(services.admin)).toBe(false);
  });
});
