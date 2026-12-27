// Public-key encryption of a backup (user decision 27/12, Vercel Blob): Vercel holds the
// PUBLIC key only (GTM_BACKUP_PUBLIC_KEY), so it can write backups but never read them;
// the private key is made on the Mac by `pnpm setup:keychain --backup-key` and lives in
// Keychain (plus the user's offline copy). Node crypto only.
//
// Each file gets a fresh random AES-256-GCM key, wrapped with RSA-OAEP (SHA-256, RSA 4096).
// Layout (all lengths big-endian):
//   "GTMBAK1\n" | u32 headerLength | header JSON | u16 wrappedKeyLength | wrappedKey | iv (12) | tag (16) | ciphertext
// The plaintext header carries the format version, the key id (first 16 hex of the
// SHA-256 of the public key, to say which key opens it) and the time only; the manifest
// is inside the ciphertext. Magic, length and header are the GCM additional data, so a
// change to any byte of the file fails decryption.
import { constants, createCipheriv, createDecipheriv, createHash, createPrivateKey, createPublicKey, generateKeyPairSync, privateDecrypt, publicEncrypt, randomBytes, type KeyObject } from "node:crypto";

export const ENVELOPE_FORMAT = "gtm-backup-envelope/1";
const MAGIC = Buffer.from("GTMBAK1\n", "ascii");
const ALG = "RSA-OAEP-256+A256GCM";
const MAX_HEADER = 4096;

export type EnvelopeHeader = { format: typeof ENVELOPE_FORMAT; alg: typeof ALG; keyId: string; createdAt: string };

function publicKeyOf(b64: string): KeyObject {
  try {
    return createPublicKey({ key: Buffer.from(b64, "base64"), format: "der", type: "spki" });
  } catch {
    throw new Error("GTM_BACKUP_PUBLIC_KEY is not a base64 SPKI public key.");
  }
}

function privateKeyOf(b64: string): KeyObject {
  try {
    return createPrivateKey({ key: Buffer.from(b64, "base64"), format: "der", type: "pkcs8" });
  } catch {
    throw new Error("The backup private key is not a base64 PKCS#8 key.");
  }
}

/** First 16 hex characters of the SHA-256 of the public key (SPKI DER). */
export function keyIdOf(publicKey: KeyObject): string {
  return createHash("sha256").update(publicKey.export({ format: "der", type: "spki" })).digest("hex").slice(0, 16);
}

/** Key id of a base64 SPKI public key. */
export function keyIdOfPublicKey(publicKeyB64: string): string {
  return keyIdOf(publicKeyOf(publicKeyB64));
}

/** A new RSA-4096 key pair, both halves as single-line base64 DER (Keychain values cannot hold newlines). */
export function generateBackupKeyPair(): { privateKey: string; publicKey: string; keyId: string } {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 4096, publicExponent: 0x10001 });
  return {
    privateKey: privateKey.export({ format: "der", type: "pkcs8" }).toString("base64"),
    publicKey: publicKey.export({ format: "der", type: "spki" }).toString("base64"),
    keyId: keyIdOf(publicKey),
  };
}

/** The public half (base64 SPKI) of a private key, and its key id. */
export function publicKeyFromPrivate(privateKeyB64: string): { publicKey: string; keyId: string } {
  const pub = createPublicKey(privateKeyOf(privateKeyB64));
  return { publicKey: pub.export({ format: "der", type: "spki" }).toString("base64"), keyId: keyIdOf(pub) };
}

export function encryptBackup(plain: Uint8Array, publicKeyB64: string, now: Date = new Date()): Uint8Array {
  const pub = publicKeyOf(publicKeyB64);
  const header: EnvelopeHeader = { format: ENVELOPE_FORMAT, alg: ALG, keyId: keyIdOf(pub), createdAt: now.toISOString() };
  const headerBytes = Buffer.from(JSON.stringify(header), "utf8");
  const len = Buffer.alloc(4);
  len.writeUInt32BE(headerBytes.length);
  const aad = Buffer.concat([MAGIC, len, headerBytes]);
  const key = randomBytes(32);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(aad);
  const ct = Buffer.concat([cipher.update(plain), cipher.final()]);
  const tag = cipher.getAuthTag();
  const wrapped = publicEncrypt({ key: pub, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256" }, key);
  key.fill(0);
  const wlen = Buffer.alloc(2);
  wlen.writeUInt16BE(wrapped.length);
  return Buffer.concat([aad, wlen, wrapped, iv, tag, ct]);
}

/** Reads the plaintext header without decrypting (which key, when). */
export function readEnvelopeHeader(bytes: Uint8Array): EnvelopeHeader {
  const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (buf.length < MAGIC.length + 4 || !buf.subarray(0, MAGIC.length).equals(MAGIC)) throw new Error("Not a GTM backup file.");
  const hlen = buf.readUInt32BE(MAGIC.length);
  if (hlen > MAX_HEADER || buf.length < MAGIC.length + 4 + hlen) throw new Error("The backup header is damaged.");
  let header: EnvelopeHeader;
  try {
    header = JSON.parse(buf.subarray(MAGIC.length + 4, MAGIC.length + 4 + hlen).toString("utf8")) as EnvelopeHeader;
  } catch {
    throw new Error("The backup header is damaged.");
  }
  if (header.format !== ENVELOPE_FORMAT || header.alg !== ALG || !/^[0-9a-f]{16}$/.test(header.keyId)) throw new Error("Unknown backup file format.");
  return header;
}

/** Decrypts and authenticates; throws on a wrong key or on any changed byte. */
export function decryptBackup(bytes: Uint8Array, privateKeyB64: string): { header: EnvelopeHeader; plain: Uint8Array } {
  const header = readEnvelopeHeader(bytes);
  const priv = privateKeyOf(privateKeyB64);
  if (keyIdOf(createPublicKey(priv)) !== header.keyId) throw new Error("This backup was encrypted for another key (key id differs).");
  const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const aadEnd = MAGIC.length + 4 + buf.readUInt32BE(MAGIC.length);
  const fail = () => new Error("The backup file is damaged or was changed (authentication failed).");
  if (buf.length < aadEnd + 2) throw fail();
  const wlen = buf.readUInt16BE(aadEnd);
  const wrappedEnd = aadEnd + 2 + wlen;
  if (buf.length < wrappedEnd + 12 + 16) throw fail();
  let key: Buffer;
  try {
    key = privateDecrypt({ key: priv, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256" }, buf.subarray(aadEnd + 2, wrappedEnd));
  } catch {
    throw fail();
  }
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, buf.subarray(wrappedEnd, wrappedEnd + 12));
    decipher.setAAD(buf.subarray(0, aadEnd));
    decipher.setAuthTag(buf.subarray(wrappedEnd + 12, wrappedEnd + 28));
    const plain = Buffer.concat([decipher.update(buf.subarray(wrappedEnd + 28)), decipher.final()]);
    return { header, plain };
  } catch {
    throw fail();
  } finally {
    key.fill(0);
  }
}
