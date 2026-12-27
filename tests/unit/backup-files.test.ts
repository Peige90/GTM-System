// Rollback / replay and signer choice (G6 re-review): the signed createdAt UTC date must equal the date in the
// file name (daily and backup:now names), --signer keeps only that writer's files, the signed header must name
// the prefix's signer, and backup:status flags a re-uploaded old file.
import { createPrivateKey, sign } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { checkSignedName, nameDate, openBackupFile } from "../../scripts/lib/backup-files";
import { backupStatus, withNewestSignature } from "../../scripts/lib/backup-status";
import { encryptBackup, generateBackupKeyPair, generateSigningKeyPair, readEnvelopeHeader, verifyEnvelope } from "@/server/backup/envelope";

const enc = generateBackupKeyPair();
const cron = generateSigningKeyPair();
const mac = generateSigningKeyPair();
const signers = [{ name: "cron", publicKey: cron.verifyKey }, { name: "mac", publicKey: mac.verifyKey }];
const at = new Date("2027-03-16T19:05:00Z");
const fileBy = (signingKey: string, when = at) => encryptBackup(Buffer.from("{}"), { publicKey: enc.publicKey, signingKey }, when);

describe("signed date vs file name", () => {
  it("reads the date of daily and backup:now names", () => {
    expect(nameDate("gtm-backups/gtm-2027-03-16.gtmbak")).toBe("2027-03-16");
    expect(nameDate("/Users/u/GTM-backups/gtm-2027-03-16T19-05-00-000Z.gtmbak")).toBe("2027-03-16");
    expect(nameDate("gtm-2027-03-16T19-05-00-000Z-branch.gtmbak")).toBe("2027-03-16");
    expect(nameDate("renamed.gtmbak")).toBeNull();
  });
  it("accepts a file whose signed day equals its name, refuses an old genuine file under a newer name", () => {
    const f = fileBy(cron.signingKey);
    expect(checkSignedName("gtm-backups/gtm-2027-03-16.gtmbak", f, { signers })).toEqual({ signer: "cron", createdAt: "2027-03-16T19:05:00.000Z" });
    expect(() => checkSignedName("gtm-backups/gtm-2027-03-20.gtmbak", f, { signers })).toThrow(/named 2027-03-20 but was signed on 2027-03-16.*rollback/);
    expect(() => checkSignedName("my-copy.gtmbak", f, { signers })).toThrow(/named without a date/);
  });
  it("--signer keeps only that writer's files", () => {
    const f = fileBy(cron.signingKey);
    expect(checkSignedName("gtm-2027-03-16.gtmbak", f, { signers, signer: "cron" }).signer).toBe("cron");
    expect(() => checkSignedName("gtm-2027-03-16.gtmbak", f, { signers, signer: "mac" })).toThrow(/signed by cron, not mac/);
    expect(() => checkSignedName("gtm-2027-03-16.gtmbak", f, { signers: signers.slice(0, 1), signer: "mac" })).toThrow(/No pinned signer named mac/);
  });
  it("openBackupFile runs the same checks on disk files before decrypting", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "gtm-bf-"));
    const wrong = path.join(dir, "gtm-2027-04-01.gtmbak");
    writeFileSync(wrong, fileBy(mac.signingKey));
    expect(() => openBackupFile(wrong, enc.privateKey, { signers })).toThrow(/rollback/);
  });
});

describe("signed header names the prefix signer", () => {
  it("a header re-signed with another signer id inside is refused", () => {
    const f = Buffer.from(fileBy(cron.signingKey));
    const hlen = f.readUInt32BE(80);
    const header = JSON.parse(f.subarray(84, 84 + hlen).toString("utf8")) as { signerId: string };
    const swapped = Buffer.from(JSON.stringify({ ...header, signerId: mac.signerId }), "utf8");
    expect(swapped.length).toBe(hlen);
    swapped.copy(f, 84);
    // Re-sign the changed file with the cron key (the prefix still says cron): the signature verifies…
    const signed = Buffer.concat([f.subarray(0, 16), f.subarray(80)]);
    sign(null, signed, createPrivateKey({ key: Buffer.from(cron.signingKey, "base64"), format: "der", type: "pkcs8" })).copy(f, 16);
    expect(verifyEnvelope(f, signers)).toBe("cron");
    // …but the header names another signer.
    expect(() => readEnvelopeHeader(f)).toThrow(/names another signer/);
  });
});

describe("backup:status checks the newest file itself", () => {
  const now = new Date("2027-03-17T08:00:00Z");
  it("reports the newest signed time and signer; FAILs a re-uploaded old file, an unsigned or unreadable one", () => {
    const base = backupStatus(["gtm-backups/gtm-2027-03-16.gtmbak"], now);
    expect(withNewestSignature(base, "gtm-backups/gtm-2027-03-16.gtmbak", fileBy(cron.signingKey), signers)).toMatchObject({ ok: true, newestSignedAt: "2027-03-16T19:05:00.000Z", signer: "cron" });
    const replay = withNewestSignature(base, "gtm-backups/gtm-2027-03-16.gtmbak", fileBy(cron.signingKey, new Date("2027-02-01T19:00:00Z")), signers);
    expect(replay).toMatchObject({ ok: false, problem: expect.stringMatching(/signed on 2027-02-01.*rollback/) });
    expect(withNewestSignature(base, "gtm-backups/gtm-2027-03-16.gtmbak", fileBy(generateSigningKeyPair().signingKey), signers)).toMatchObject({ ok: false, problem: expect.stringMatching(/unknown signer/) });
    expect(withNewestSignature(base, "gtm-backups/gtm-2027-03-16.gtmbak", null, signers)).toMatchObject({ ok: false, problem: "the newest file could not be read" });
  });
});
