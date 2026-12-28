// check:db --pre-pii on the Mac (G6): (1) the baseline built in a new embedded
// cluster equals a database freshly migrated on another server, so only real
// differences fail; (2) the PASS record is signed with the Keychain item
// gtm-pre-pii-key (here in a throwaway keychain, never the login keychain) and
// the gate accepts it only with that key.
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Pool } from "pg";
import { afterAll, describe, expect, inject, it } from "vitest";
import { cleanBaseline, readFingerprint } from "../../scripts/lib/clean-baseline";
import { KEYCHAIN, keychainPassword } from "../../scripts/lib/keychain";
import { runMigrations } from "../../scripts/lib/migrate";
import { assertPiiGate, readPrePiiKey, writePrePiiPass } from "../../scripts/lib/pii-gate";
import { forensicChecks } from "../../scripts/lib/pre-pii";
import { addGenericPassword } from "../../scripts/setup/keychain-write";
import { throwawayKeychain } from "./throwaway-keychain";
import { dropDatabaseWhenIdle } from "../support/drop-db";

const kc = throwawayKeychain();
const admin = new Pool({ connectionString: inject("ownerUrl"), max: 1 });
const db = `gtm_pp_mac_${randomBytes(4).toString("hex")}`;
afterAll(async () => {
  kc.cleanup();
  await dropDatabaseWhenIdle(admin, db);
  await admin.end();
});

describe("check:db --pre-pii on the Mac", () => {
  it("the embedded clean-migration baseline matches a freshly migrated database on another cluster", async () => {
    await admin.query(`CREATE DATABASE ${db}`);
    const u = new URL(inject("ownerUrl"));
    u.pathname = `/${db}`;
    const pool = new Pool({ connectionString: u.toString(), max: 1 });
    try {
      await runMigrations(pool, "test");
    } finally {
      await pool.end();
    }
    const [baseline, target] = await Promise.all([cleanBaseline(), readFingerprint(u.toString())]);
    const bad = forensicChecks(target, baseline, { present: [], allowed: [] }).filter((r) => !r.ok);
    expect(bad).toEqual([]);
    expect(baseline.relations.length).toBeGreaterThan(20);
  }, 120_000);

  it("signs the PASS with gtm-pre-pii-key from Keychain; the gate needs that key", async () => {
    const value = randomBytes(24).toString("hex");
    await addGenericPassword({ service: KEYCHAIN.prePiiKey, value, keychain: kc.file });
    const key = readPrePiiKey((s) => keychainPassword(s, { keychain: kc.file }));
    expect(key).toBe(value);
    const target = { host: "ep-x.c-9.us-east-2.aws.neon.tech", database: "neondb" };
    const file = path.join(mkdtempSync(path.join(tmpdir(), "gtm-pp-")), "pre-pii-pass.json");
    writePrePiiPass(target, key, { file });
    expect(readFileSync(file, "utf8")).not.toContain(value);
    const decisions = { gPii: { value: "RESET-DONE" as const, decidedAt: new Date().toISOString(), ...target } };
    expect(() => assertPiiGate(target, { decisions, passFile: file, key: () => readPrePiiKey((s) => keychainPassword(s, { keychain: kc.file })) })).not.toThrow();
    expect(() => assertPiiGate(target, { decisions, passFile: file, key: () => randomBytes(24).toString("hex") })).toThrow(/not signed/);
  });
});
