// Encrypted and signed backup files and retention (user decision 27/12; G6 security S1, S4, S6): round trip;
// any changed byte fails; the signature is checked against PINNED signers before anything is parsed or decrypted
// (forged-but-encrypted, tampered signature, unknown signer, empty trust list all refused); a wrong decryption key
// fails; retention keeps 14 daily + the newest of 8 older ISO weeks, never touches other names or future dates.
import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  decryptBackup,
  encryptBackup,
  generateBackupKeyPair,
  generateSigningKeyPair,
  publicKeyFromPrivate,
  readEnvelopeHeader,
  signerIdOf,
  verifyEnvelope,
} from "@/server/backup/envelope";
import { type Backup, MAX_BACKUP_FILE_BYTES, backupProblems, parseBackup, serializeBackup, sha256 } from "@/server/backup/logical";
import { BACKUP_NAME_RE, backupPathname, readAll, retentionPlan } from "@/server/backup/store";
import { BACKUP_ENCRYPTION_KEY_ID, BACKUP_SIGNERS } from "@/server/backup/trust";

const keys = generateBackupKeyPair();
const other = generateBackupKeyPair();
const cron = generateSigningKeyPair();
const mac = generateSigningKeyPair();
const attacker = generateSigningKeyPair();
const pinned = [{ name: "cron", publicKey: cron.verifyKey }, { name: "mac", publicKey: mac.verifyKey }];

describe("backup envelope", () => {
  const plain = randomBytes(5_000);
  const file = encryptBackup(plain, { publicKey: keys.publicKey, signingKey: cron.signingKey }, new Date("2027-03-16T19:00:00Z"));

  it("round-trips; the plaintext header holds format, algorithm, key id, signer id and time only", () => {
    const out = decryptBackup(file, keys.privateKey, pinned);
    expect(Buffer.from(out.plain).equals(plain)).toBe(true);
    expect(out.signer).toBe("cron");
    expect(readEnvelopeHeader(file)).toEqual({ format: "gtm-backup-envelope/2", alg: "RSA-OAEP-256+A256GCM+Ed25519", keyId: keys.keyId, signerId: cron.signerId, createdAt: "2027-03-16T19:00:00.000Z" });
    expect(signerIdOf(cron.verifyKey)).toBe(cron.signerId);
    expect(publicKeyFromPrivate(keys.privateKey)).toEqual({ publicKey: keys.publicKey, keyId: keys.keyId });
    const byMac = encryptBackup(plain, { publicKey: keys.publicKey, signingKey: mac.signingKey });
    expect(decryptBackup(byMac, keys.privateKey, pinned).signer).toBe("mac");
    expect(Buffer.from(byMac).equals(Buffer.from(encryptBackup(plain, { publicKey: keys.publicKey, signingKey: mac.signingKey })))).toBe(false);
  });

  it("fails on any changed byte, in every part of the file (signature first)", () => {
    const flips = [0, 8, 12, 20, 40, 80, 90, 120, file.length - 5_000 - 30, file.length - 5_000 - 10, file.length - 2_500, file.length - 1];
    for (const at of [...flips, ...Array.from({ length: 40 }, () => Math.floor(Math.random() * file.length))]) {
      const bad = Buffer.from(file);
      bad[at] = bad[at]! ^ 0x01;
      expect(() => decryptBackup(bad, keys.privateKey, pinned), `byte ${at}`).toThrow();
    }
    expect(() => decryptBackup(file.subarray(0, file.length - 1), keys.privateKey, pinned)).toThrow(/signature/);
    expect(() => decryptBackup(Buffer.concat([file, Buffer.from([0])]), keys.privateKey, pinned)).toThrow(/signature/);
  });

  it("refuses a forged file: encrypted to the right key but signed by an unpinned key, or re-signed after a change", () => {
    // What someone with the public key and the Blob token can make: a well-formed encrypted file with their own data.
    const forged = encryptBackup(randomBytes(100), { publicKey: keys.publicKey, signingKey: attacker.signingKey });
    expect(() => decryptBackup(forged, keys.privateKey, pinned)).toThrow(/not pinned \(unknown signer\)/);
    // Pinned signer id spliced onto the forged body: the signature does not verify.
    const spliced = Buffer.from(forged);
    Buffer.from(file).copy(spliced, 8, 8, 16);
    expect(() => decryptBackup(spliced, keys.privateKey, pinned)).toThrow(/does not verify/);
    // A tampered signature on a genuine file.
    const tampered = Buffer.from(file);
    tampered[30] = tampered[30]! ^ 0xff;
    expect(() => verifyEnvelope(tampered, pinned)).toThrow(/does not verify/);
    // Nothing pinned: nothing is trusted.
    expect(() => decryptBackup(file, keys.privateKey, [])).toThrow(/No backup signer is pinned/);
    // Old unsigned format.
    const v1 = Buffer.concat([Buffer.from("GTMBAK1\n"), randomBytes(200)]);
    expect(() => decryptBackup(v1, keys.privateKey, pinned)).toThrow(/old, unsigned/);
  });

  it("names the key: another private key is refused before decrypting", () => {
    expect(() => decryptBackup(file, other.privateKey, pinned)).toThrow(/another key/);
    expect(() => encryptBackup(plain, { publicKey: "not-a-key", signingKey: cron.signingKey })).toThrow(/GTM_BACKUP_PUBLIC_KEY/);
    expect(() => encryptBackup(plain, { publicKey: keys.publicKey, signingKey: keys.privateKey })).toThrow(/not an Ed25519 key/);
    expect(() => decryptBackup(Buffer.from("hello world, not a backup at all, really not"), keys.privateKey, pinned)).toThrow(/Not a signed GTM backup/);
  });

  it("the repo's trust file is either empty (every restore refuses) or pins exactly a cron and a mac signer and one key id", () => {
    if (BACKUP_ENCRYPTION_KEY_ID === null) {
      // Before setup:keychain --backup-key fills it.
      expect(BACKUP_SIGNERS).toEqual([]);
      expect(() => verifyEnvelope(file, BACKUP_SIGNERS)).toThrow(/No backup signer is pinned/);
      return;
    }
    // Pinned (production, 28/12): public values only, in the shape setup:keychain writes.
    expect(BACKUP_ENCRYPTION_KEY_ID).toMatch(/^[0-9a-f]{16}$/);
    expect(BACKUP_SIGNERS.map((s) => s.name).sort()).toEqual(["cron", "mac"]);
    for (const s of BACKUP_SIGNERS) expect(s.publicKey).toMatch(/^MCowBQYDK2VwAyEA[A-Za-z0-9+/]{43}=$/); // Ed25519 SPKI, base64
    expect(new Set(BACKUP_SIGNERS.map((s) => s.publicKey)).size).toBe(2);
    // A file from any other signer is still refused against the pinned list.
    expect(() => verifyEnvelope(file, BACKUP_SIGNERS)).toThrow(/unknown signer/);
  });
});

describe("hostile sizes (S6)", () => {
  it("a stream over the cap is refused while reading; a too-large buffer is refused before gunzip", async () => {
    const big = new ReadableStream<Uint8Array>({
      start(c) {
        for (let i = 0; i < 5; i++) c.enqueue(new Uint8Array(1024));
        c.close();
      },
    });
    await expect(readAll(big, 4096)).rejects.toThrow(/larger than 256 MB/);
    expect(() => parseBackup({ byteLength: MAX_BACKUP_FILE_BYTES + 1 } as Uint8Array)).toThrow(/larger than 256 MB/);
  });
});

describe("backup bundle", () => {
  const b: Backup = {
    manifest: {
      format: "gtm-logical-backup/1",
      createdAt: "2027-03-16T19:00:00.000Z",
      source: { host: "ep-x.example", database: "neondb", role: "gtm_backup", serverVersion: "17.2" },
      latestMigration: { hash: "h", createdAt: 1 },
      tables: [
        { table: "gtm.accounts", rows: 2, sha256: sha256('{"id":1}\n{"id":2}\n'), recordSha256: sha256("(1)\n(2)\n"), excluded: false },
        { table: "gtm.auth_session", rows: 0, sha256: sha256(""), recordSha256: sha256(""), excluded: true },
        { table: "drizzle.__drizzle_migrations", rows: 1, sha256: sha256('{"id":1}\n'), recordSha256: sha256("(1)\n"), excluded: false },
      ],
    },
    data: { "gtm.accounts": '{"id":1}\n{"id":2}\n', "gtm.auth_session": "", "drizzle.__drizzle_migrations": '{"id":1}\n' },
  };
  it("serialises and parses back; a whole bundle has no problem", () => {
    expect(parseBackup(serializeBackup(b))).toEqual(b);
    expect(backupProblems(b)).toEqual([]);
  });
  it("names every kind of damage", () => {
    const c = structuredClone(b);
    c.data["gtm.accounts"] = '{"id":1}\n';
    c.data["gtm.extra"] = "";
    delete c.data["drizzle.__drizzle_migrations"];
    expect(backupProblems(c)).toEqual([
      "gtm.accounts: 1 rows, manifest says 2",
      "gtm.accounts: sha256 differs from the manifest",
      "drizzle.__drizzle_migrations: data missing",
      "gtm.extra: data not in the manifest",
    ]);
    expect(() => parseBackup(Buffer.from("not gzip"))).toThrow(/gzip/);
  });
});

describe("retention", () => {
  const day = (d: string) => `gtm-backups/gtm-${d}.gtmbak`;
  it("one file per UTC day", () => {
    expect(backupPathname(new Date("2027-03-16T23:59:59+07:00"))).toBe(day("2027-03-16"));
    expect(BACKUP_NAME_RE.test(day("2027-03-16"))).toBe(true);
    expect(BACKUP_NAME_RE.test("gtm-backups/other.txt")).toBe(false);
  });
  it("keeps the 14 newest days and the newest file of each of the 8 ISO weeks before them; other names never deleted", () => {
    const names = Array.from({ length: 120 }, (_, i) => day(new Date(Date.UTC(2027, 3, 30) - i * 86_400_000).toISOString().slice(0, 10)));
    const plan = retentionPlan([...names, "gtm-backups/readme.txt", "elsewhere/gtm-2027-01-01.gtmbak"], new Date("2027-04-30T20:00:00Z"));
    expect(plan.keep.slice(0, 14)).toEqual(names.slice(0, 14));
    expect(plan.keep.length).toBe(14 + 8);
    expect(plan.delete.length).toBe(120 - plan.keep.length);
    expect([...plan.keep, ...plan.delete]).not.toContain("gtm-backups/readme.txt");
    expect([...plan.keep, ...plan.delete]).not.toContain("elsewhere/gtm-2027-01-01.gtmbak");
    // Weekly copies: older than the daily window, one per ISO week, the newest day of that week (a Sunday after the first).
    const weekly = plan.keep.slice(14).map((p) => new Date(`${BACKUP_NAME_RE.exec(p)![1]}T00:00:00Z`));
    expect(weekly.every((d) => d < new Date(`${BACKUP_NAME_RE.exec(names[13]!)![1]}T00:00:00Z`))).toBe(true);
    expect(weekly.slice(1).every((d) => d.getUTCDay() === 0)).toBe(true);
    expect(retentionPlan([day("2027-01-01")], new Date("2027-04-30T00:00:00Z"))).toEqual({ keep: [day("2027-01-01")], delete: [] });
  });

  it("names dated after today are neither kept nor deleted and push no real backup out (14 planted future files)", () => {
    const real = Array.from({ length: 20 }, (_, i) => day(new Date(Date.UTC(2027, 3, 30) - i * 86_400_000).toISOString().slice(0, 10)));
    const future = Array.from({ length: 14 }, (_, i) => day(`2099-01-${String(i + 1).padStart(2, "0")}`));
    const withFuture = retentionPlan([...real, ...future], new Date("2027-04-30T20:00:00Z"));
    expect(withFuture).toEqual(retentionPlan(real, new Date("2027-04-30T20:00:00Z")));
    expect(withFuture.keep.slice(0, 14)).toEqual(real.slice(0, 14));
    for (const f of future) expect([...withFuture.keep, ...withFuture.delete]).not.toContain(f);
  });
});
