// Core of `pnpm setup:keychain` (setup plan §3.2 phase 4, build plan §3.1), separate from the
// terminal and the clipboard so it is tested against a throwaway keychain.
// Never overwrites an existing item (re-running changes no secret in use).
import type { GoogleKeychainServices, KeychainServices } from "../lib/keychain";
import type { Ask } from "../lib/prompt";
import type { SecretStore } from "./keychain-write";
import { generatePassword } from "./password";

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

/** Generated items. auth-secret asks on every read (rare, user-run commands only). */
function generatedItems(s: KeychainServices) {
  return [
    { service: s.app, length: 32, askOnRead: false },
    { service: s.backup, length: 32, askOnRead: false },
    { service: s.cronSecret, length: 48, askOnRead: false },
    { service: s.authSecret, length: 48, askOnRead: true },
  ];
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

export async function setupKeychain(deps: KeychainSetupDeps): Promise<KeychainSetupResult> {
  const { store, services, log } = deps;
  const result: KeychainSetupResult = { created: [], existing: [] };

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
