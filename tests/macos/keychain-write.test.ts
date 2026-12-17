// S-2: keychain-write.ts writes through `security -i` stdin. The value never
// appears in argv (`ps`), on security's stdout/stderr, or in errors.
import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { SECURITY_BIN, keychainHas, keychainPassword } from "../../scripts/lib/keychain";
import { parseDecryptAcl } from "../../scripts/setup/checks";
import { addGenericPassword, deleteGenericPassword, keychainStore, quoteForSecurity } from "../../scripts/setup/keychain-write";
import { dumpAcl, throwawayKeychain } from "./throwaway-keychain";

const kc = throwawayKeychain();
afterAll(() => kc.cleanup());
const tag = randomBytes(3).toString("hex");
const svc = (name: string) => `gtm-test-${tag}-${name}`;
const marker = () => `MARK${randomBytes(12).toString("hex")}`;

describe("keychain-write (S-2)", () => {
  it("writes and reads back; the value is never in ps output", async () => {
    const value = marker();
    const writing = addGenericPassword({ service: svc("plain"), value, keychain: kc.file });
    const snapshots: string[] = [];
    for (let i = 0; i < 5; i++) snapshots.push(execFileSync("/bin/ps", ["-ax", "-o", "args"], { encoding: "utf8" }));
    await writing;
    for (const s of snapshots) expect(s).not.toContain(value);
    expect(keychainPassword(svc("plain"), { keychain: kc.file })).toBe(value);
  });

  it("security -i prints nothing containing the value on stdout or stderr", async () => {
    const value = marker();
    const command = `add-generic-password -a "gtm" -s ${quoteForSecurity(svc("raw"))} -w ${quoteForSecurity(value)} ${quoteForSecurity(kc.file)}\n`;
    const { out, err, code, ps } = await new Promise<{ out: string; err: string; code: number | null; ps: string }>((resolve) => {
      const child = spawn(SECURITY_BIN, ["-i"]);
      let out = "";
      let err = "";
      child.stdout.on("data", (d) => (out += String(d)));
      child.stderr.on("data", (d) => (err += String(d)));
      const ps = execFileSync("/bin/ps", ["-ax", "-o", "args"], { encoding: "utf8" });
      child.on("close", (code) => resolve({ out, err, code, ps }));
      child.stdin.end(command);
    });
    expect(code).toBe(0);
    expect(out + err).not.toContain(value);
    expect(ps).not.toContain(value);
  });

  it("round-trips quotes, backslashes, dollars and spaces", async () => {
    const value = `${marker()} "q' \\ $HOME end`;
    await addGenericPassword({ service: svc("tricky"), value, keychain: kc.file });
    expect(keychainPassword(svc("tricky"), { keychain: kc.file })).toBe(value);
  });

  it("never overwrites, and the error does not contain the value", async () => {
    const value = marker();
    await addGenericPassword({ service: svc("dup"), value, keychain: kc.file });
    const second = marker();
    const err = (await addGenericPassword({ service: svc("dup"), value: second, keychain: kc.file }).catch((e: Error) => e)) as Error;
    expect(err.message).toMatch(/already exists/);
    expect(err.message).not.toContain(second);
    expect(keychainPassword(svc("dup"), { keychain: kc.file })).toBe(value);
  });

  it('askOnRead sets -T "" (no trusted app); default items trust /usr/bin/security', async () => {
    await addGenericPassword({ service: svc("ask"), value: marker(), keychain: kc.file, askOnRead: true });
    const dump = dumpAcl(kc.file);
    expect(dump).not.toMatch(/MARK[0-9a-f]{24}/);
    const acl = parseDecryptAcl(dump, [svc("ask"), svc("plain")]);
    expect(acl[svc("ask")]).toEqual([]);
    expect(acl[svc("plain")]).toEqual(["/usr/bin/security"]);
    // Existence is visible without reading the secret (no dialog).
    expect(keychainHas(svc("ask"), { keychain: kc.file })).toBe(true);
  });

  it("deletes items; the store wrapper reports presence", async () => {
    const store = keychainStore({ keychain: kc.file });
    await store.add(svc("gone"), marker());
    expect(await store.has(svc("gone"))).toBe(true);
    await deleteGenericPassword(svc("gone"), { keychain: kc.file });
    expect(await store.has(svc("gone"))).toBe(false);
    await expect(store.get(svc("gone"))).rejects.toThrow(/No Keychain item/);
  });
});
