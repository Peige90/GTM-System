// Core of `pnpm setup:keychain` (setup plan §3.2 phase 4, build plan §3.1), separate from the
// terminal and the clipboard so it is tested against a throwaway keychain.
// Never overwrites an existing item (re-running changes no secret in use).
import type { GoogleKeychainServices, KeychainServices } from "../lib/keychain";
import type { Ask } from "../lib/prompt";
import type { SecretStore } from "./keychain-write";
import { generatePassword } from "./password";
import { generateBackupKeyPair, generateSigningKeyPair, keyIdOfPublicKey, publicKeyFromPrivate } from "../../src/server/backup/envelope";

export type KeychainSetupDeps = {
  store: SecretStore;
  services: KeychainServices;
  readClipboard: () => Promise<string>;
  clearClipboard: () => Promise<void>;
  ask: Ask;
  log: (line: string) => void;
};

export type KeychainSetupResult = { created: string[]; existing: string[] };

/** Neon role passwords (e.g. npg_…): anything else in the clipboard is not stored. */
export const OWNER_PASSWORD_RE = /^[A-Za-z0-9_]{12,128}$/;

/** Generated items. auth-secret and pre-pii-key ask on every read (rare, user-run commands only). */
function generatedItems(s: KeychainServices) {
  return [
    { service: s.app, length: 32, askOnRead: false },
    { service: s.backup, length: 32, askOnRead: false },
    { service: s.cronSecret, length: 48, askOnRead: false },
    { service: s.authSecret, length: 48, askOnRead: true },
    { service: s.prePiiKey, length: 48, askOnRead: true },
  ];
}

/** What src/server/backup/trust.ts pins: the encryption key id and the two writers' verify keys. */
export type BackupTrust = { encryptionKeyId: string; cronVerifyKey: string; macVerifyKey: string };

/**
 * Backup keys (user decision 27/12; G6 security S1): the RSA encryption pair — the private key (asks on every read)
 * never leaves this Mac, the public key goes to Vercel as GTM_BACKUP_PUBLIC_KEY — and two Ed25519 signing pairs, one
 * for the daily cron (its signing key goes to Vercel as GTM_BACKUP_SIGNING_KEY) and one for pnpm backup:now (stays
 * here). Signing keys ask on every read; public halves are silent. Never overwritten: a new encryption key would
 * make the existing backups unreadable, a new signing key would make them untrusted. Returns what trust.ts pins.
 */
export async function setupBackupKey(deps: Pick<KeychainSetupDeps, "store" | "services" | "log">, result: KeychainSetupResult = { created: [], existing: [] }): Promise<KeychainSetupResult & { keyId: string; trust: BackupTrust }> {
  const { store, services, log } = deps;
  let keyId: string;
  if (await store.has(services.backupPrivateKey)) {
    result.existing.push(services.backupPrivateKey);
    if (await store.has(services.backupPublicKey)) {
      result.existing.push(services.backupPublicKey);
      // The public half is readable without a dialog; the private key is not read at all.
      keyId = keyIdOfPublicKey(await store.get(services.backupPublicKey));
    } else {
      const pub = publicKeyFromPrivate(await store.get(services.backupPrivateKey));
      await store.add(services.backupPublicKey, pub.publicKey);
      result.created.push(services.backupPublicKey);
      keyId = pub.keyId;
    }
    log(`${services.backupPrivateKey}: already present, left unchanged (key id ${keyId})`);
  } else {
    const pair = generateBackupKeyPair();
    await store.add(services.backupPrivateKey, pair.privateKey, { askOnRead: true });
    if (await store.has(services.backupPublicKey)) await store.remove(services.backupPublicKey);
    await store.add(services.backupPublicKey, pair.publicKey);
    result.created.push(services.backupPrivateKey, services.backupPublicKey);
    keyId = pair.keyId;
    log(
      [
        `${services.backupPrivateKey}: created (RSA 4096, key id ${pair.keyId}). Backups can only be decrypted with it.`,
        "  Keep an OFFLINE copy now (SETUP.md): Keychain Access > gtm-backup-private-key > Show password > paste into your password manager.",
        "  Without this key no backup can be read; nobody (Vercel included) can recover it.",
      ].join("\n"),
    );
  }
  const verifyKeys: string[] = [];
  for (const [signing, verifying, who] of [
    [services.backupCronSigningKey, services.backupCronVerifyKey, "the daily cron"],
    [services.backupMacSigningKey, services.backupMacVerifyKey, "pnpm backup:now"],
  ] as const) {
    if ((await store.has(signing)) && (await store.has(verifying))) {
      result.existing.push(signing, verifying);
      verifyKeys.push(await store.get(verifying));
      continue;
    }
    if (await store.has(signing)) throw new Error(`${signing} exists without ${verifying}: delete ${signing} in Keychain Access and run again (the backups it signed stay readable only if you keep its verify key pinned).`);
    const pair = generateSigningKeyPair();
    if (await store.has(verifying)) await store.remove(verifying);
    await store.add(signing, pair.signingKey, { askOnRead: true });
    await store.add(verifying, pair.verifyKey);
    result.created.push(signing, verifying);
    verifyKeys.push(pair.verifyKey);
    log(`${signing}: created (Ed25519, signer ${pair.signerId}) for ${who}.`);
  }
  return { ...result, keyId, trust: { encryptionKeyId: keyId, cronVerifyKey: verifyKeys[0]!, macVerifyKey: verifyKeys[1]! } };
}

/** The text of src/server/backup/trust.ts for these keys (public values only). */
export function renderTrustFile(t: BackupTrust): string {
  for (const v of [t.cronVerifyKey, t.macVerifyKey]) if (!/^[A-Za-z0-9+/=]{40,100}$/.test(v)) throw new Error("not a base64 verify key");
  if (!/^[0-9a-f]{16}$/.test(t.encryptionKeyId)) throw new Error("not a key id");
  return `// Pinned trust anchors of the backups (G6 security S1, S3). PUBLIC keys only, nothing secret.
// Written by \`pnpm setup:keychain --backup-key\` from the keys it made in Keychain; commit and
// deploy this file. Until it is filled the cron writes no backup and every restore refuses.
//   BACKUP_ENCRYPTION_KEY_ID  key id of gtm-backup-public-key: the cron refuses to encrypt to any other key
//   BACKUP_SIGNERS            Ed25519 verify keys of the two writers: the cron (Vercel) and backup:now (Mac)
import type { TrustedSigner } from "./envelope";

export const BACKUP_ENCRYPTION_KEY_ID: string | null = ${JSON.stringify(t.encryptionKeyId)};

export const BACKUP_SIGNERS: readonly TrustedSigner[] = [
  { name: "cron", publicKey: ${JSON.stringify(t.cronVerifyKey)} },
  { name: "mac", publicKey: ${JSON.stringify(t.macVerifyKey)} },
];
`;
}

/** Vercel Blob token pattern (vercel_blob_rw_…). */
export const BLOB_TOKEN_RE = /^vercel_blob_rw_[A-Za-z0-9_]{16,200}$/;

/** BLOB_READ_WRITE_TOKEN of the backup store, from the clipboard (for pnpm backup:pull). Never overwritten. */
export async function setupBlobToken(deps: KeychainSetupDeps): Promise<KeychainSetupResult> {
  const { store, services, log } = deps;
  const result: KeychainSetupResult = { created: [], existing: [] };
  if (await store.has(services.blobToken)) {
    result.existing.push(services.blobToken);
    log(`${services.blobToken}: already present, left unchanged`);
    return result;
  }
  log("Vercel > Storage > the private backup store > Settings (or .env.local tab) > BLOB_READ_WRITE_TOKEN: copy ONLY the token (vercel_blob_rw_...).");
  await deps.ask("Copy the token, then press Enter here (Ctrl-C to stop): ");
  let value: string;
  try {
    value = (await deps.readClipboard()).replace(/[\r\n]+$/, "").trim();
  } finally {
    await deps.clearClipboard();
  }
  if (!BLOB_TOKEN_RE.test(value)) throw new Error("The clipboard does not look like a Vercel Blob read-write token (vercel_blob_rw_...). Nothing stored; the clipboard was cleared.");
  await store.add(services.blobToken, value, { askOnRead: true });
  result.created.push(services.blobToken);
  log(`${services.blobToken}: stored from the clipboard; clipboard cleared`);
  return result;
}

/** Google OAuth client ID and secret as Google Cloud Console shows them. */
export const GOOGLE_CLIENT_ID_RE = /^\d+-[A-Za-z0-9_]+\.apps\.googleusercontent\.com$/;
export const GOOGLE_CLIENT_SECRET_RE = /^[A-Za-z0-9_-]{20,128}$/;

/**
 * `pnpm setup:keychain --google` (SETUP.md, Google sign-in step): the OAuth
 * client ID, then the client secret, each read once from the clipboard (which
 * is cleared after each read) and checked for Google's format before storing.
 * Existing items are left alone. Values are never printed.
 */
export async function setupGoogleKeychain(deps: Omit<KeychainSetupDeps, "services"> & { services: GoogleKeychainServices }): Promise<KeychainSetupResult> {
  const { store, services, log } = deps;
  const result: KeychainSetupResult = { created: [], existing: [] };
  const items = [
    { service: services.clientId, what: "the Client ID (…apps.googleusercontent.com)", re: GOOGLE_CLIENT_ID_RE, askOnRead: false },
    { service: services.clientSecret, what: "the Client secret", re: GOOGLE_CLIENT_SECRET_RE, askOnRead: true },
  ];
  for (const item of items) {
    if (await store.has(item.service)) {
      result.existing.push(item.service);
      log(`${item.service}: already present, left unchanged`);
      continue;
    }
    log(`${item.service}: Google Cloud Console > APIs & Services > Credentials > your OAuth client: copy ${item.what}.`);
    await deps.ask("Copy it, then press Enter here (Ctrl-C to stop): ");
    let value: string;
    try {
      value = (await deps.readClipboard()).trim();
    } finally {
      await deps.clearClipboard();
    }
    if (!item.re.test(value)) {
      throw new Error(`The clipboard does not look like ${item.what}. Nothing stored for ${item.service}; the clipboard was cleared.`);
    }
    await store.add(item.service, value, { askOnRead: item.askOnRead });
    result.created.push(item.service);
    log(`${item.service}: stored from the clipboard; clipboard cleared`);
  }
  return result;
}

export async function setupKeychain(deps: KeychainSetupDeps): Promise<KeychainSetupResult & { trust?: BackupTrust }> {
  const { store, services, log } = deps;
  const result: KeychainSetupResult & { trust?: BackupTrust } = { created: [], existing: [] };

  for (const item of generatedItems(services)) {
    if (await store.has(item.service)) {
      result.existing.push(item.service);
      log(`${item.service}: already present, left unchanged`);
      continue;
    }
    await store.add(item.service, generatePassword(item.length), { askOnRead: item.askOnRead });
    result.created.push(item.service);
    log(`${item.service}: created (random ${item.length} characters)`);
  }
  result.trust = (await setupBackupKey(deps, result)).trust;

  if (await store.has(services.admin)) {
    result.existing.push(services.admin);
    log(`${services.admin}: already present, left unchanged`);
    return result;
  }
  // User decision 17/12: the Neon integration stays connected and the owner password is not reset,
  // so its source is the Vercel integration variable (never `vercel env pull`, never the chat).
  log(
    [
      `${services.admin} is missing. Per the 17/12 decision the owner password comes from the Vercel integration variables:`,
      "  Vercel > project > Settings > Environment Variables > PGPASSWORD (or the password part of DATABASE_URL_UNPOOLED) > Reveal,",
      "  then copy ONLY the password (npg_...). It is read from the clipboard once and the clipboard is cleared.",
    ].join("\n"),
  );
  await deps.ask("Copy just the password, then press Enter here (Ctrl-C to stop): ");
  let value: string;
  try {
    value = (await deps.readClipboard()).replace(/[\r\n]+$/, "").trim();
  } finally {
    await deps.clearClipboard();
  }
  if (!OWNER_PASSWORD_RE.test(value)) {
    throw new Error(
      "The clipboard does not look like a Neon role password (12-128 letters, digits or _). " +
        "Nothing stored; the clipboard was cleared. Copy only the password from the Vercel variable PGPASSWORD and rerun.",
    );
  }
  await store.add(services.admin, value, { askOnRead: true });
  result.created.push(services.admin);
  log(`${services.admin}: stored from the clipboard; clipboard cleared`);
  return result;
}
