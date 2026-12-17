// Core of `pnpm setup:keychain` (setup plan §3.2 phase 4), separate from the
// terminal and the clipboard so it is tested against a throwaway keychain.
// Never overwrites an existing item (re-running changes no secret in use).
import type { KeychainServices } from "../lib/keychain";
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
  const reset = await deps.ask(
    "Phase 0 first: did you disconnect the database from Vercel and THEN reset the neondb_owner password in the Neon console? Type yes: ",
  );
  if (reset.trim().toLowerCase() !== "yes") throw new Error("Do phase 0 first (SETUP.md). The owner password was not stored.");
  await deps.ask("Copy the NEW neondb_owner password from the Neon console, then press Enter here: ");
  let value: string;
  try {
    value = (await deps.readClipboard()).replace(/[\r\n]+$/, "").trim();
  } finally {
    await deps.clearClipboard();
  }
  if (!OWNER_PASSWORD_RE.test(value)) {
    throw new Error(
      "The clipboard does not look like a Neon role password (12-128 letters, digits or _). " +
        "Nothing stored; the clipboard was cleared. Copy the password again from the Neon console and rerun.",
    );
  }
  await store.add(services.admin, value, { askOnRead: true });
  result.created.push(services.admin);
  log(`${services.admin}: stored from the clipboard; clipboard cleared`);
  return result;
}
