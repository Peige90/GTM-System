// S-6 with a real (throwaway) keychain: create, rerun, rotate, and resume
// after a failed login test, against the local test database.
import { randomBytes } from "node:crypto";
import { Client, Pool } from "pg";
import { afterAll, describe, expect, inject, it } from "vitest";
import { keychainPassword } from "../../scripts/lib/keychain";
import { keychainStore } from "../../scripts/setup/keychain-write";
import { generatePassword } from "../../scripts/setup/password";
import { type RolesDeps, ensureRoles, nextService, rotateRole } from "../../scripts/setup/roles-core";
import { throwawayKeychain } from "./throwaway-keychain";

const kc = throwawayKeychain();
const owner = new Pool({ connectionString: inject("ownerUrl"), max: 1 });
const tag = randomBytes(3).toString("hex");
const APP = `gtm_t${tag}_app`;
const BACKUP = `gtm_t${tag}_backup`;
const S_APP = `gtm-test-${tag}-app`;
const S_BACKUP = `gtm-test-${tag}-backup`;
afterAll(async () => {
  for (const r of [APP, BACKUP]) await owner.query(`DROP ROLE IF EXISTS ${r}`);
  await owner.end();
  kc.cleanup();
});

async function canLogin(role: string, password: string): Promise<boolean> {
  const url = new URL(inject("ownerUrl"));
  url.username = role;
  url.password = password;
  const c = new Client({ connectionString: url.toString() });
  try {
    await c.connect();
    return true;
  } catch {
    return false;
  } finally {
    await c.end().catch(() => {});
  }
}

describe("setup:roles with Keychain (S-6)", () => {
  it("creates, keeps passwords on rerun, rotates, and resumes after a failed login test", async () => {
    const store = keychainStore({ keychain: kc.file });
    const read = (s: string) => keychainPassword(s, { keychain: kc.file });
    await store.add(S_APP, `MARK${generatePassword(28)}`);
    await store.add(S_BACKUP, `MARK${generatePassword(28)}`);
    const log: string[] = [];
    let failLogin = 0;
    const deps: RolesDeps = {
      owner,
      store,
      roles: [
        { role: APP, service: S_APP },
        { role: BACKUP, service: S_BACKUP },
      ],
      loginTest: async (role, password) => {
        if (failLogin-- > 0) throw new Error("injected login failure");
        if (!(await canLogin(role, password))) throw new Error("login failed");
      },
      generate: () => `MARK${generatePassword(28)}`,
      log: (l) => log.push(l),
    };

    await ensureRoles(deps);
    const first = read(S_APP);
    expect(await canLogin(APP, first)).toBe(true);
    await ensureRoles(deps);
    expect(read(S_APP)).toBe(first);

    await rotateRole(deps, { role: APP, service: S_APP }, { resume: false });
    const second = read(S_APP);
    expect(second).not.toBe(first);
    expect(await store.has(nextService(S_APP))).toBe(false);
    expect(await canLogin(APP, second)).toBe(true);
    expect(await canLogin(APP, first)).toBe(false);

    failLogin = 1;
    await expect(rotateRole(deps, { role: APP, service: S_APP }, { resume: false })).rejects.toThrow();
    const pending = read(nextService(S_APP));
    expect(await canLogin(APP, pending)).toBe(true);
    expect(read(S_APP)).toBe(second);
    await expect(rotateRole(deps, { role: APP, service: S_APP }, { resume: false })).rejects.toThrow(/--resume/);
    await rotateRole(deps, { role: APP, service: S_APP }, { resume: true });
    expect(read(S_APP)).toBe(pending);
    expect(await store.has(nextService(S_APP))).toBe(false);

    expect(log.join("\n")).not.toMatch(/MARK[A-Za-z0-9]{28}/);
  });
});
