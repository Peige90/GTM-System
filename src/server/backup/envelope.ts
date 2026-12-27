// Encrypted AND signed backup files (user decision 27/12, Vercel Blob; G6 security S1).
// Confidentiality: Vercel holds only the RSA PUBLIC key (GTM_BACKUP_PUBLIC_KEY); the private
// key is made on the Mac by `pnpm setup:keychain --backup-key` and lives in Keychain (plus the
// user's offline copy). Each file gets a fresh AES-256-GCM key wrapped with RSA-OAEP-256.
// Authenticity: every file is signed with Ed25519 by its writer — the cron's key (Vercel env
// GTM_BACKUP_SIGNING_KEY, Production only) or the Mac's key (Keychain) — and a reader accepts
// only signers whose public keys are pinned in the repo (src/server/backup/trust.ts). Someone
// holding the public encryption key and the Blob token can write a well-formed encrypted file,
// but cannot sign it, so a forged backup (e.g. with their own admin account) is refused.
//
// Layout (lengths big-endian):
//   "GTMBAK2\n" (8) | signerId (8) | signature (64)
//   | u32 headerLength | header JSON | u16 wrappedKeyLength | wrappedKey | iv (12) | tag (16) | ciphertext
// signerId = first 8 bytes of SHA-256 of the signer's public key (SPKI DER). The signature covers
// every byte of the file except itself (magic, signerId and everything after the signature), and it
// is checked against the pinned signer BEFORE the header is parsed or anything is decrypted.
// GCM additional data = magic + signerId + headerLength + header, so a changed header also fails
// decryption. The header holds the format, algorithm, encryption key id, signer id and time only.
import {
  constants,
  createCipheriv,
  createDecipheriv,
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  privateDecrypt,
  publicEncrypt,
  randomBytes,
  sign,
  verify,
  type KeyObject,
} from "node:crypto";

export const ENVELOPE_FORMAT = "gtm-backup-envelope/2";
const MAGIC = Buffer.from("GTMBAK2\n", "ascii");
const ALG = "RSA-OAEP-256+A256GCM+Ed25519";
const MAX_HEADER = 4096;
const SIGNER_ID_BYTES = 8;
const SIG_BYTES = 64;
const PREFIX = MAGIC.length + SIGNER_ID_BYTES + SIG_BYTES;

export type EnvelopeHeader = { format: typeof ENVELOPE_FORMAT; alg: typeof ALG; keyId: string; signerId: string; createdAt: string };
/** A pinned verify key (base64 SPKI Ed25519). */
export type TrustedSigner = { name: string; publicKey: string };

function spki(b64: string, what: string, type: "rsa" | "ed25519"): KeyObject {
  let k: KeyObject;
  try {
    k = createPublicKey({ key: Buffer.from(b64, "base64"), format: "der", type: "spki" });
  } catch {
    throw new Error(`${what} is not a base64 SPKI public key.`);
  }
  if (k.asymmetricKeyType !== type) throw new Error(`${what} is not an ${type === "rsa" ? "RSA" : "Ed25519"} key.`);
  return k;
}

function pkcs8(b64: string, what: string, type: "rsa" | "ed25519"): KeyObject {
  let k: KeyObject;
  try {
    k = createPrivateKey({ key: Buffer.from(b64, "base64"), format: "der", type: "pkcs8" });
  } catch {
    throw new Error(`${what} is not a base64 PKCS#8 key.`);
  }
  if (k.asymmetricKeyType !== type) throw new Error(`${what} is not an ${type === "rsa" ? "RSA" : "Ed25519"} key.`);
  return k;
}

const derOf = (k: KeyObject) => k.export({ format: "der", type: "spki" });
/** First 16 hex characters of the SHA-256 of the public key (SPKI DER). */
export function keyIdOf(publicKey: KeyObject): string {
  return createHash("sha256").update(derOf(publicKey)).digest("hex").slice(0, 16);
}
const signerIdBytes = (k: KeyObject) => createHash("sha256").update(derOf(k)).digest().subarray(0, SIGNER_ID_BYTES);

/** Key id of a base64 SPKI RSA public key. */
export function keyIdOfPublicKey(publicKeyB64: string): string {
  return keyIdOf(spki(publicKeyB64, "GTM_BACKUP_PUBLIC_KEY", "rsa"));
}

/** Signer id (16 hex) of a base64 SPKI Ed25519 verify key. */
export function signerIdOf(verifyKeyB64: string): string {
  return signerIdBytes(spki(verifyKeyB64, "The backup verify key", "ed25519")).toString("hex");
}

/** A new RSA-4096 encryption key pair, both halves as single-line base64 DER (Keychain values cannot hold newlines). */
export function generateBackupKeyPair(): { privateKey: string; publicKey: string; keyId: string } {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 4096, publicExponent: 0x10001 });
  return { privateKey: privateKey.export({ format: "der", type: "pkcs8" }).toString("base64"), publicKey: derOf(publicKey).toString("base64"), keyId: keyIdOf(publicKey) };
}

/** A new Ed25519 signing key pair (base64 PKCS#8 / SPKI). */
export function generateSigningKeyPair(): { signingKey: string; verifyKey: string; signerId: string } {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  return { signingKey: privateKey.export({ format: "der", type: "pkcs8" }).toString("base64"), verifyKey: derOf(publicKey).toString("base64"), signerId: signerIdBytes(publicKey).toString("hex") };
}

/** The public half (base64 SPKI) of the RSA private key, and its key id. */
export function publicKeyFromPrivate(privateKeyB64: string): { publicKey: string; keyId: string } {
  const pub = createPublicKey(pkcs8(privateKeyB64, "The backup private key", "rsa"));
  return { publicKey: derOf(pub).toString("base64"), keyId: keyIdOf(pub) };
}

export function encryptBackup(plain: Uint8Array, keys: { publicKey: string; signingKey: string }, now: Date = new Date()): Uint8Array {
  const pub = spki(keys.publicKey, "GTM_BACKUP_PUBLIC_KEY", "rsa");
  const signer = pkcs8(keys.signingKey, "GTM_BACKUP_SIGNING_KEY", "ed25519");
  const sid = signerIdBytes(createPublicKey(signer));
  const header: EnvelopeHeader = { format: ENVELOPE_FORMAT, alg: ALG, keyId: keyIdOf(pub), signerId: sid.toString("hex"), createdAt: now.toISOString() };
  const headerBytes = Buffer.from(JSON.stringify(header), "utf8");
  const len = Buffer.alloc(4);
  len.writeUInt32BE(headerBytes.length);
  const aad = Buffer.concat([MAGIC, sid, len, headerBytes]);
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
  const body = Buffer.concat([len, headerBytes, wlen, wrapped, iv, tag, ct]);
  const signature = sign(null, Buffer.concat([MAGIC, sid, body]), signer);
  return Buffer.concat([MAGIC, sid, signature, body]);
}

/**
 * Checks magic, signer and signature — before anything else is read. Returns the signer's name.
 * Refuses an empty trust list, an unknown signer and any changed byte.
 */
export function verifyEnvelope(bytes: Uint8Array, signers: readonly TrustedSigner[]): string {
  const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (buf.length < PREFIX + 4 || !buf.subarray(0, MAGIC.length).equals(MAGIC)) throw new Error("Not a signed GTM backup file (or an old, unsigned one).");
  if (!signers.length) throw new Error("No backup signer is pinned in src/server/backup/trust.ts: refusing to trust any file.");
  const sid = buf.subarray(MAGIC.length, MAGIC.length + SIGNER_ID_BYTES);
  const match = signers.find((s) => signerIdBytes(spki(s.publicKey, `Pinned signer ${s.name}`, "ed25519")).equals(sid));
  if (!match) throw new Error("This backup was signed by a key that is not pinned (unknown signer): refusing it.");
  const signed = Buffer.concat([buf.subarray(0, MAGIC.length + SIGNER_ID_BYTES), buf.subarray(PREFIX)]);
  const ok = verify(null, signed, spki(match.publicKey, `Pinned signer ${match.name}`, "ed25519"), buf.subarray(MAGIC.length + SIGNER_ID_BYTES, PREFIX));
  if (!ok) throw new Error("The backup signature does not verify: the file was changed or forged.");
  return match.name;
}

/** Plaintext header of a file whose signature verified (which keys, when). */
export function readEnvelopeHeader(bytes: Uint8Array): EnvelopeHeader {
  const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const hlen = buf.readUInt32BE(PREFIX);
  if (hlen > MAX_HEADER || buf.length < PREFIX + 4 + hlen) throw new Error("The backup header is damaged.");
  let header: EnvelopeHeader;
  try {
    header = JSON.parse(buf.subarray(PREFIX + 4, PREFIX + 4 + hlen).toString("utf8")) as EnvelopeHeader;
  } catch {
    throw new Error("The backup header is damaged.");
  }
  if (header.format !== ENVELOPE_FORMAT || header.alg !== ALG || !/^[0-9a-f]{16}$/.test(header.keyId)) throw new Error("Unknown backup file format.");
  // The signed header must name the same signer as the prefix the signature was checked with.
  if (header.signerId !== buf.subarray(MAGIC.length, MAGIC.length + SIGNER_ID_BYTES).toString("hex")) throw new Error("The backup header names another signer than its signature.");
  if (typeof header.createdAt !== "string" || Number.isNaN(Date.parse(header.createdAt))) throw new Error("The backup header has no valid time.");
  return header;
}

/** Verifies the signature (pinned signers), then decrypts and authenticates. Throws on any problem. */
export function decryptBackup(bytes: Uint8Array, privateKeyB64: string, signers: readonly TrustedSigner[]): { header: EnvelopeHeader; plain: Uint8Array; signer: string } {
  const signer = verifyEnvelope(bytes, signers);
  const header = readEnvelopeHeader(bytes);
  const priv = pkcs8(privateKeyB64, "The backup private key", "rsa");
  if (keyIdOf(createPublicKey(priv)) !== header.keyId) throw new Error("This backup was encrypted for another key (key id differs).");
  const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const aadEnd = PREFIX + 4 + buf.readUInt32BE(PREFIX);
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
    decipher.setAAD(Buffer.concat([MAGIC, buf.subarray(MAGIC.length, MAGIC.length + SIGNER_ID_BYTES), buf.subarray(PREFIX, aadEnd)]));
    decipher.setAuthTag(buf.subarray(wrappedEnd + 12, wrappedEnd + 28));
    const plain = Buffer.concat([decipher.update(buf.subarray(wrappedEnd + 28)), decipher.final()]);
    return { header, plain, signer };
  } catch {
    throw fail();
  } finally {
    key.fill(0);
  }
}
