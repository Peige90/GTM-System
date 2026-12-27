// Encrypted backup files and retention (user decision 27/12, G6): round trip; any changed byte (header, wrapped
// key, iv, tag, ciphertext) fails; a wrong key fails before decrypting; the header shows the key id only;
// retention keeps 14 daily + the newest of 8 ISO weeks and never touches other names.
import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { decryptBackup, encryptBackup, generateBackupKeyPair, publicKeyFromPrivate, readEnvelopeHeader } from "@/server/backup/envelope";
import { type Backup, backupProblems, parseBackup, serializeBackup, sha256 } from "@/server/backup/logical";
import { BACKUP_NAME_RE, backupPathname, retentionPlan } from "@/server/backup/store";

const keys = generateBackupKeyPair();
const other = generateBackupKeyPair();

describe("backup envelope", () => {
  const plain = randomBytes(5_000);
  const file = encryptBackup(plain, keys.publicKey, new Date("2027-03-16T19:00:00Z"));

  it("round-trips, and the plaintext header holds format, algorithm, key id and time only", () => {
    expect(Buffer.from(decryptBackup(file, keys.privateKey).plain).equals(plain)).toBe(true);
    expect(readEnvelopeHeader(file)).toEqual({ format: "gtm-backup-envelope/1", alg: "RSA-OAEP-256+A256GCM", keyId: keys.keyId, createdAt: "2027-03-16T19:00:00.000Z" });
    expect(publicKeyFromPrivate(keys.privateKey)).toEqual({ publicKey: keys.publicKey, keyId: keys.keyId });
    // Two encryptions of the same bytes differ (fresh key and iv per file).
    expect(Buffer.from(encryptBackup(plain, keys.publicKey)).equals(Buffer.from(encryptBackup(plain, keys.publicKey)))).toBe(false);
  });

  it("fails on any changed byte, in every part of the file", () => {
    const flips = [8, 12, 20, 40, 60, file.length - 5_000 - 30, file.length - 5_000 - 10, file.length - 2_500, file.length - 1];
    for (const at of [...flips, ...Array.from({ length: 40 }, () => Math.floor(Math.random() * file.length))]) {
      const bad = Buffer.from(file);
      bad[at] = bad[at]! ^ 0x01;
      expect(() => decryptBackup(bad, keys.privateKey), `byte ${at}`).toThrow();
    }
    expect(() => decryptBackup(file.subarray(0, file.length - 1), keys.privateKey)).toThrow(/damaged|changed/);
    expect(() => decryptBackup(Buffer.concat([file, Buffer.from([0])]), keys.privateKey)).toThrow(/damaged|changed/);
  });

  it("names the key: another private key is refused before decrypting", () => {
    expect(() => decryptBackup(file, other.privateKey)).toThrow(/another key/);
    expect(() => encryptBackup(plain, "not-a-key")).toThrow(/GTM_BACKUP_PUBLIC_KEY/);
    expect(() => decryptBackup(Buffer.from("hello world, not a backup"), keys.privateKey)).toThrow(/Not a GTM backup/);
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
        { table: "gtm.accounts", rows: 2, sha256: sha256('{"id":1}\n{"id":2}\n'), excluded: false },
        { table: "gtm.auth_session", rows: 0, sha256: sha256(""), excluded: true },
        { table: "drizzle.__drizzle_migrations", rows: 1, sha256: sha256('{"id":1}\n'), excluded: false },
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
    const plan = retentionPlan([...names, "gtm-backups/readme.txt", "elsewhere/gtm-2027-01-01.gtmbak"]);
    expect(plan.keep.slice(0, 14)).toEqual(names.slice(0, 14));
    expect(plan.keep.length).toBe(14 + 8);
    expect(plan.delete.length).toBe(120 - plan.keep.length);
    expect([...plan.keep, ...plan.delete]).not.toContain("gtm-backups/readme.txt");
    expect([...plan.keep, ...plan.delete]).not.toContain("elsewhere/gtm-2027-01-01.gtmbak");
    // Weekly copies: older than the daily window, one per ISO week, the newest day of that week (a Sunday after the first).
    const weekly = plan.keep.slice(14).map((p) => new Date(`${BACKUP_NAME_RE.exec(p)![1]}T00:00:00Z`));
    expect(weekly.every((d) => d < new Date(`${BACKUP_NAME_RE.exec(names[13]!)![1]}T00:00:00Z`))).toBe(true);
    expect(weekly.slice(1).every((d) => d.getUTCDay() === 0)).toBe(true);
    expect(retentionPlan([day("2027-01-01")])).toEqual({ keep: [day("2027-01-01")], delete: [] });
  });
});
