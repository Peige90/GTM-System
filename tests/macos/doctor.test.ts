// S-1: the doctor runs against a throwaway keychain whose items hold marker
// strings; its output reports each item and never contains a marker.
import { randomBytes } from "node:crypto";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { keychainServices } from "../../scripts/lib/keychain";
import { formatRows } from "../../scripts/setup/checks";
import { realProbes, runDoctor } from "../../scripts/setup/doctor-core";
import { addGenericPassword } from "../../scripts/setup/keychain-write";
import { throwawayKeychain } from "./throwaway-keychain";

const kc = throwawayKeychain();
const dir = mkdtempSync(path.join(tmpdir(), "gtm-doctor-"));
afterAll(() => {
  kc.cleanup();
  rmSync(dir, { recursive: true, force: true });
});

describe("setup:doctor (S-1)", () => {
  it("reports Keychain items and ACLs without printing any value", async () => {
    const services = keychainServices(`gtm-test-${randomBytes(3).toString("hex")}-`);
    const markers: string[] = [];
    for (const [key, service] of Object.entries(services)) {
      const value = `MARK${randomBytes(12).toString("hex")}`;
      markers.push(value);
      await addGenericPassword({ service, value, keychain: kc.file, askOnRead: ["admin", "authSecret", "prePiiKey", "backupPrivateKey", "backupAccessKey", "backupCronSigningKey", "backupMacSigningKey"].includes(key) });
    }
    const prodEnv = path.join(dir, "prod.env");
    writeFileSync(
      prodEnv,
      [
        "GTM_PROD_POOLER_HOST=ep-x-pooler.c-9.us-east-2.aws.neon.tech",
        "GTM_PROD_DIRECT_HOST=ep-x.c-9.us-east-2.aws.neon.tech",
        "GTM_PROD_DATABASE=neondb",
        "GTM_PROD_OWNER_ROLE=neondb_owner",
        "GTM_PROD_URL=https://gtm.example.com",
        "GTM_PROD_PG_MAJOR=17",
      ].join("\n"),
    );
    chmodSync(prodEnv, 0o600);

    // Real probes for the Keychain, prod.env and FileVault; no network calls to Vercel in tests.
    const probes = { ...realProbes({ repoDir: dir, keychain: kc.file, prodEnvFile: prodEnv, decisionsFile: path.join(dir, "decisions.json") }), vercelVersion: () => null };
    const rows = runDoctor(probes, services);
    const text = formatRows(rows).join("\n");
    for (const m of markers) expect(text).not.toContain(m);
    expect(rows.filter((r) => r.check.startsWith("Keychain item")).map((r) => r.status)).toEqual(Array(13).fill("PASS"));
    expect(rows.find((r) => r.check.startsWith("Keychain ACLs"))).toMatchObject({ status: "PASS", detail: "13 item(s) checked" });
    expect(rows.find((r) => r.check.startsWith("prod.env"))!.status).toBe("PASS");
    expect(rows.find((r) => r.check.startsWith("Vercel project linked"))!.status).toBe("TODO");
    expect(["PASS", "FAIL"]).toContain(rows.find((r) => r.check.startsWith("FileVault"))!.status);
  });
});
