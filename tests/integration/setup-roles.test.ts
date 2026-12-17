// S-6: setup:roles core on the local test database. Roles are throwaway
// gtm_t* names; Keychain is an in-memory fake here (the real-Keychain variant
// runs in `pnpm test:macos`). Fault injection at every rotation step.
import { randomBytes } from "node:crypto";
import { Client, Pool } from "pg";
import { afterAll, beforeEach, describe, expect, inject, it } from "vitest";
import type { SecretStore } from "../../scripts/setup/keychain-write";
import { generatePassword } from "../../scripts/setup/password";
import { type Queryable, type RolesDeps, ensureRoles, nextService, rotateRole } from "../../scripts/setup/roles-core";

const owner = new Pool({ connectionString: inject("ownerUrl"), max: 1 });
const tag = randomBytes(3).toString("hex");
const APP = `gtm_t${tag}_app`;
const BACKUP = `gtm_t${tag}_backup`;
const S_APP = `gtm-test-${tag}-app`;
const S_BACKUP = `gtm-test-${tag}-backup`;

afterAll(async () => {
  for (const r of [APP, BACKUP]) await owner.query(`DROP ROLE IF EXISTS ${r}`);
  await owner.end();
});

/** Passwords carry a marker so leaks into output are detectable. */
const marked = () => `MARK${generatePassword(28)}`;

type FakeStore = SecretStore & { items: Map<string, string>; failNext: Partial<Record<"add" | "remove" | "get", string>> };
function fakeStore(): FakeStore {
  const items = new Map<string, string>();
  const failNext: FakeStore["failNext"] = {};
  return {
    items,
    failNext,
    has: async (s) => items.has(s),
    get: async (s) => {
      if (failNext.get === s) {
        delete failNext.get;
        return "a-different-value";
      }
      const v = items.get(s);
      if (v === undefined) throw new Error(`No Keychain item "${s}"`);
      return v;
    },
    add: async (s, v) => {
      if (failNext.add === s) {
        delete failNext.add;
        throw new Error("injected add failure");
      }
      if (items.has(s)) throw new Error("The specified item already exists in the keychain.");
      items.set(s, v);
    },
    remove: async (s) => {
      if (failNext.remove === s) {
        delete failNext.remove;
        throw new Error("injected remove failure");
      }
      items.delete(s);
    },
  };
}

async function canLogin(role: string, password: string): Promise<boolean> {
  const url = new URL(inject("ownerUrl"));
  url.username = role;
  url.password = password;
  const c = new Client({ connectionString: url.toString() });
  try {
    await c.connect();
    await c.query("SELECT 1");
    return true;
  } catch {
    return false;
  } finally {
    await c.end().catch(() => {});
  }
}

let log: string[];
let store: FakeStore;
let failLogin = 0;
let failAlter = 0;

function deps(overrides: Partial<RolesDeps> = {}): RolesDeps {
  const query: Queryable["query"] = async (text, params) => {
    if (failAlter > 0 && text.startsWith("ALTER ROLE")) {
      failAlter--;
      throw Object.assign(new Error("injected ALTER failure"), { code: "57P01" });
    }
    return owner.query(text, params as unknown[]);
  };
  return {
    owner: { query },
    store,
    roles: [
      { role: APP, service: S_APP },
      { role: BACKUP, service: S_BACKUP },
    ],
    loginTest: async (role, password) => {
      if (failLogin > 0) {
        failLogin--;
        throw new Error("injected login failure");
      }
      if (!(await canLogin(role, password))) throw new Error("login failed");
    },
    generate: marked,
    log: (l) => log.push(l),
    ...overrides,
  };
}

function expectNoMarkerIn(...texts: string[]) {
  for (const t of texts) expect(t).not.toMatch(/MARK[A-Za-z0-9]{28}/);
}

describe("setup:roles (S-6)", () => {
  beforeEach(async () => {
    for (const r of [APP, BACKUP]) await owner.query(`DROP ROLE IF EXISTS ${r}`);
    log = [];
    store = fakeStore();
    store.items.set(S_APP, marked());
    store.items.set(S_BACKUP, marked());
    failLogin = 0;
    failAlter = 0;
  });

  it("creates both roles by SQL, each signs in; a rerun changes no password", async () => {
    expect(await ensureRoles(deps())).toEqual({ created: [APP, BACKUP], existing: [] });
    const attrs = await owner.query(
      "SELECT rolname, rolcanlogin, rolsuper, rolcreaterole, rolcreatedb FROM pg_roles WHERE rolname = ANY($1) ORDER BY 1",
      [[APP, BACKUP]],
    );
    expect(attrs.rows).toEqual(
      [APP, BACKUP].sort().map((rolname) => ({ rolname, rolcanlogin: true, rolsuper: false, rolcreaterole: false, rolcreatedb: false })),
    );
    const before = new Map(store.items);
    expect(await ensureRoles(deps())).toEqual({ created: [], existing: [APP, BACKUP] });
    expect(store.items).toEqual(before);
    expect(await canLogin(APP, store.items.get(S_APP)!)).toBe(true);
    expectNoMarkerIn(log.join("\n"));
  });

  it("refuses when Keychain lacks the item, or when a role exists without one", async () => {
    store.items.delete(S_BACKUP);
    await expect(ensureRoles(deps())).rejects.toThrow(/setup:keychain/);
    await owner.query(`CREATE ROLE ${BACKUP} LOGIN`);
    await expect(ensureRoles(deps())).rejects.toThrow(/--rotate/);
  });

  it("checks pg_roles right before CREATE ROLE: a role created meanwhile sends no statement", async () => {
    const sent: string[] = [];
    let firstCheck = true;
    const racing = deps({
      owner: {
        query: async (t, p) => {
          sent.push(t);
          // ensureRoles' own check sees no role; the role appears before the DDL (concurrent run).
          if (t.includes("pg_roles") && firstCheck) {
            firstCheck = false;
            await owner.query(`CREATE ROLE ${APP} LOGIN`);
            return { rows: [] };
          }
          return owner.query(t, p as unknown[]);
        },
      },
    });
    await expect(ensureRoles(racing)).rejects.toThrow(/already exists \(created meanwhile\?\)\. Nothing sent/);
    expect(sent.filter((t) => t.startsWith("CREATE ROLE"))).toEqual([]);
  });

  it("never shows the password when Postgres rejects the statement", async () => {
    // Corrupt the statement so the error text quotes the password literal.
    const broken = deps({
      owner: { query: (t, p) => owner.query(t.replace(/PASSWORD ('[^']*')/, "PASSWORD $1 $1"), p as unknown[]) },
    });
    const err = (await ensureRoles(broken).catch((e: Error) => e)) as Error;
    expect(err.message).toMatch(/^Postgres error 42601/);
    expectNoMarkerIn(err.message, String(err.stack), JSON.stringify(err), log.join("\n"));
  });

  it("--rotate: .next, ALTER, login, promote; both Keychain and the database change", async () => {
    await ensureRoles(deps());
    const old = store.items.get(S_APP)!;
    await rotateRole(deps(), { role: APP, service: S_APP }, { resume: false });
    const now = store.items.get(S_APP)!;
    expect(now).not.toBe(old);
    expect(store.items.has(nextService(S_APP))).toBe(false);
    expect(await canLogin(APP, now)).toBe(true);
    expect(await canLogin(APP, old)).toBe(false);
    expectNoMarkerIn(log.join("\n"));
  });

  type Fault = { name: string; inject: () => void; dbHasNew: boolean };
  const faults: Fault[] = [
    { name: "ALTER ROLE", inject: () => (failAlter = 1), dbHasNew: false },
    { name: "login test", inject: () => (failLogin = 1), dbHasNew: true },
    { name: "removing the old item", inject: () => (store.failNext.remove = S_APP), dbHasNew: true },
    { name: "adding the new item", inject: () => (store.failNext.add = S_APP), dbHasNew: true },
    { name: "reading back the new item (mismatch)", inject: () => (store.failNext.get = S_APP), dbHasNew: true },
    { name: "removing .next", inject: () => (store.failNext.remove = nextService(S_APP)), dbHasNew: true },
  ];

  it.each(faults)("a failure at $name keeps the new password in .next and --resume finishes", async (fault) => {
    await ensureRoles(deps());
    const old = store.items.get(S_APP)!;
    fault.inject();
    const err = (await rotateRole(deps(), { role: APP, service: S_APP }, { resume: false }).catch((e: Error) => e)) as Error;
    expect(err).toBeInstanceOf(Error);
    const pending = store.items.get(nextService(S_APP));
    expect(pending).toBeDefined();
    expect(pending).not.toBe(old);
    expect(await canLogin(APP, fault.dbHasNew ? pending! : old)).toBe(true);
    expectNoMarkerIn(err.message, log.join("\n"));

    // A plain --rotate now refuses: it could overwrite a password that ALTER ROLE already set.
    await expect(rotateRole(deps(), { role: APP, service: S_APP }, { resume: false })).rejects.toThrow(/--resume/);
    // ensureRoles also refuses while a rotation is unfinished.
    await expect(ensureRoles(deps())).rejects.toThrow(/unfinished rotation/);

    await rotateRole(deps(), { role: APP, service: S_APP }, { resume: true });
    expect(store.items.get(S_APP)).toBe(pending);
    expect(store.items.has(nextService(S_APP))).toBe(false);
    expect(await canLogin(APP, pending!)).toBe(true);
    expect(await canLogin(APP, old)).toBe(false);
  });

  it("a failure storing .next changes nothing; --resume without .next refuses", async () => {
    await ensureRoles(deps());
    const old = store.items.get(S_APP)!;
    store.failNext.add = nextService(S_APP);
    await expect(rotateRole(deps(), { role: APP, service: S_APP }, { resume: false })).rejects.toThrow(/injected/);
    expect(store.items.get(S_APP)).toBe(old);
    expect(await canLogin(APP, old)).toBe(true);
    await expect(rotateRole(deps(), { role: APP, service: S_APP }, { resume: true })).rejects.toThrow(/Nothing to resume/);
  });
});
