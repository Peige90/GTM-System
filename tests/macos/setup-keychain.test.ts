// setup:keychain core against a throwaway keychain with "gtm-test-" items and
// a fake clipboard (the real clipboard is never touched).
import { randomBytes } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { googleKeychainServices, keychainPassword, keychainServices } from "../../scripts/lib/keychain";
import { parseDecryptAcl } from "../../scripts/setup/checks";
import { type KeychainSetupDeps, setupGoogleKeychain, setupKeychain } from "../../scripts/setup/keychain-core";
import { keychainStore } from "../../scripts/setup/keychain-write";
import { meetsPolicy } from "../../scripts/setup/password";
import { dumpAcl, throwawayKeychain } from "./throwaway-keychain";

const kc = throwawayKeychain();
afterAll(() => kc.cleanup());

function deps(services: ReturnType<typeof keychainServices>, clipboard: string, cancel = false) {
  const log: string[] = [];
  const questions: string[] = [];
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
    ask: async (q) => {
      questions.push(q);
      if (cancel) throw new Error("Cancelled.");
      return "";
    },
    log: (l) => log.push(l),
  };
  return { d, log, calls, questions };
}

describe("setup:keychain", () => {
  it("creates the five secrets and stores the owner password from the clipboard, then clears it", async () => {
    const services = keychainServices(`gtm-test-${randomBytes(3).toString("hex")}-`);
    const owner = `npg_MARKowner${randomBytes(10).toString("hex")}`;
    const { d, log, calls } = deps(services, `${owner}\n`);
    const r = await setupKeychain(d);
    // Everything but the Blob token (that comes later, pnpm setup:keychain --blob-token).
    const firstRun = Object.values(services).filter((s) => s !== services.blobToken).sort();
    expect(r.created.sort()).toEqual(firstRun);
    expect(calls).toEqual({ read: 1, clear: 1 });
    // Silent items are readable without a dialog and meet the policy.
    expect(meetsPolicy(keychainPassword(services.app, { keychain: kc.file }))).toBe(true);
    expect(meetsPolicy(keychainPassword(services.backup, { keychain: kc.file }))).toBe(true);
    expect(meetsPolicy(keychainPassword(services.cronSecret, { keychain: kc.file }), 48)).toBe(true);
    // admin and auth-secret ask on every read: check the ACL, do not read them (that opens a dialog).
    const acl = parseDecryptAcl(dumpAcl(kc.file), [services.admin, services.authSecret, services.prePiiKey, services.backupPrivateKey, services.backupPublicKey, services.app]);
    expect(acl).toEqual({ [services.admin]: [], [services.authSecret]: [], [services.prePiiKey]: [], [services.backupPrivateKey]: [], [services.backupPublicKey]: ["/usr/bin/security"], [services.app]: ["/usr/bin/security"] });
    expect(log.join("\n")).not.toContain(owner);

    // Re-run: nothing overwritten, clipboard untouched.
    const appBefore = keychainPassword(services.app, { keychain: kc.file });
    const again = deps(services, "SHOULD-NOT-BE-READ");
    const r2 = await setupKeychain(again.d);
    expect(r2.created).toEqual([]);
    expect(r2.existing.sort()).toEqual(firstRun);
    expect(again.calls).toEqual({ read: 0, clear: 0 });
    expect(keychainPassword(services.app, { keychain: kc.file })).toBe(appBefore);
  });

  it("explains the 17/12 source (Vercel PGPASSWORD) once, asks no reset confirmation, and reads nothing if cancelled", async () => {
    const services = keychainServices(`gtm-test-${randomBytes(3).toString("hex")}-`);
    const { d, log, calls, questions } = deps(services, "npg_MARKwhatever123456", true);
    await expect(setupKeychain(d)).rejects.toThrow(/Cancelled/);
    expect(calls.read).toBe(0);
    expect(await d.store.has(services.admin)).toBe(false);
    const text = log.join("\n");
    expect(text).toMatch(/17\/12 decision/);
    expect(text).toMatch(/PGPASSWORD/);
    expect(text).toMatch(/DATABASE_URL_UNPOOLED/);
    expect(text.match(/PGPASSWORD/g)).toHaveLength(1);
    expect(questions).toEqual(["Copy just the password, then press Enter here (Ctrl-C to stop): "]);
    expect([...questions, text].join("\n")).not.toMatch(/reset|disconnect|Type yes/i);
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

  it("backup key: a new RSA pair (private asks on read, public silent), never overwritten; --blob-token checks the clipboard", async () => {
    const { setupBackupKey, setupBlobToken } = await import("../../scripts/setup/keychain-core");
    const { keyIdOfPublicKey } = await import("../../src/server/backup/envelope");
    const services = keychainServices(`gtm-test-${randomBytes(3).toString("hex")}-`);
    const { d, log } = deps(services, "not a token");
    const first = await setupBackupKey(d);
    expect(first.created).toEqual([services.backupPrivateKey, services.backupPublicKey, services.backupCronSigningKey, services.backupCronVerifyKey, services.backupMacSigningKey, services.backupMacVerifyKey]);
    // trust.ts pins exactly these public values (signer ids of the two verify keys, the encryption key id).
    const { renderTrustFile } = await import("../../scripts/setup/keychain-core");
    const { signerIdOf } = await import("../../src/server/backup/envelope");
    const text = renderTrustFile(first.trust);
    expect(text).toContain(`BACKUP_ENCRYPTION_KEY_ID: string | null = "${first.keyId}"`);
    expect(signerIdOf(first.trust.cronVerifyKey)).not.toBe(signerIdOf(first.trust.macVerifyKey));
    expect(text).toContain(first.trust.cronVerifyKey);
    expect(text).not.toMatch(/PRIVATE|MC4CAQAw/);
    const pub = keychainPassword(services.backupPublicKey, { keychain: kc.file });
    expect(keyIdOfPublicKey(pub)).toBe(first.keyId);
    expect(log.join("\n")).toMatch(/OFFLINE copy/);
    expect(log.join("\n")).not.toContain(pub);
    const again = await setupBackupKey(d);
    expect(again).toMatchObject({ created: [], keyId: first.keyId });
    expect(keychainPassword(services.backupPublicKey, { keychain: kc.file })).toBe(pub);
    const acl = parseDecryptAcl(dumpAcl(kc.file), [services.backupPrivateKey, services.backupCronSigningKey, services.backupMacSigningKey, services.backupCronVerifyKey]);
    expect(acl).toEqual({ [services.backupPrivateKey]: [], [services.backupCronSigningKey]: [], [services.backupMacSigningKey]: [], [services.backupCronVerifyKey]: ["/usr/bin/security"] });
    // Blob token: anything but vercel_blob_rw_… is refused and the clipboard cleared.
    await expect(setupBlobToken(d)).rejects.toThrow(/clipboard was cleared/);
    expect(await d.store.has(services.blobToken)).toBe(false);
    const token = `vercel_blob_rw_${randomBytes(12).toString("hex")}_${randomBytes(16).toString("hex")}`;
    const ok = deps(services, `${token}\n`);
    expect((await setupBlobToken(ok.d)).created).toEqual([services.blobToken]);
    expect(ok.calls).toEqual({ read: 1, clear: 1 });
    expect(ok.log.join("\n")).not.toContain(token);
  });
});

describe("setup:keychain --google", () => {
  /** A clipboard that holds a different value on each read. */
  function googleDeps(clips: string[]) {
    const base = deps(keychainServices("gtm-test-unused-"), "");
    let i = 0;
    const d = { ...base.d, services: googleKeychainServices(`gtm-test-${randomBytes(3).toString("hex")}-`) };
    d.readClipboard = async () => {
      base.calls.read++;
      return clips[i++] ?? "";
    };
    return { ...base, d };
  }

  it("stores the client ID (readable) and the client secret (asks on read), clearing the clipboard after each", async () => {
    const id = `${Date.now()}-marktest${randomBytes(4).toString("hex")}.apps.googleusercontent.com`;
    const secret = `GOCSPX-MARK${randomBytes(12).toString("hex")}`;
    const { d, log, calls } = googleDeps([`${id}\n`, secret]);
    const r = await setupGoogleKeychain(d);
    expect(r.created).toEqual([d.services.clientId, d.services.clientSecret]);
    expect(calls).toEqual({ read: 2, clear: 2 });
    expect(keychainPassword(d.services.clientId, { keychain: kc.file })).toBe(id);
    const acl = parseDecryptAcl(dumpAcl(kc.file), [d.services.clientId, d.services.clientSecret]);
    expect(acl).toEqual({ [d.services.clientId]: ["/usr/bin/security"], [d.services.clientSecret]: [] });
    expect(log.join("\n")).not.toContain(secret);
    const again = await setupGoogleKeychain({ ...d, readClipboard: async () => "SHOULD-NOT-BE-READ" });
    expect(again).toEqual({ created: [], existing: [d.services.clientId, d.services.clientSecret] });
  });

  it("refuses a clipboard that is not a Google client ID, without echoing it", async () => {
    const clip = "my secret notes, not an id";
    const { d, calls } = googleDeps([clip]);
    const err = (await setupGoogleKeychain(d).catch((e: Error) => e)) as Error;
    expect(err.message).toMatch(/clipboard was cleared/);
    expect(err.message).not.toContain(clip);
    expect(calls).toEqual({ read: 1, clear: 1 });
    expect(await d.store.has(d.services.clientId)).toBe(false);
  });
});
