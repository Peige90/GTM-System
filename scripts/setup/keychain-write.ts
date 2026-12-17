// Write and delete Keychain items without the value ever reaching argv
// (setup plan §2 "ghi Keychain không lộ argv"). `security add-generic-password
// -w <value>` would show the value in `ps`; instead `/usr/bin/security -i`
// reads the command from stdin. Spike (step 0): no echo on stdout/stderr, the
// value is absent from `ps -ax -o args`, `-T ""` is honoured, and items
// without -T stay readable by /usr/bin/security without a dialog.
import { spawn } from "node:child_process";
import { KEYCHAIN_ACCOUNT, SECURITY_BIN, type KeychainOptions, keychainHas, keychainPassword } from "../lib/keychain";

/** Quote one word for `security -i` (double quotes; backslash escapes `\` and `"`). */
export function quoteForSecurity(value: string): string {
  if (/[\0\r\n]/.test(value)) throw new Error("Keychain values and names cannot contain newlines.");
  return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

function runSecurity(command: string, secret: string | undefined): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(SECURITY_BIN, ["-i"], { stdio: ["pipe", "ignore", "pipe"] });
    let err = "";
    child.stderr.on("data", (d) => (err += String(d)));
    child.on("error", () => reject(new Error("Could not run /usr/bin/security.")));
    child.on("close", (code) => {
      if (code === 0) return resolve();
      // stderr may echo the command; never pass the secret on.
      const first = (secret ? err.split(secret).join("[redacted]") : err).split("\n")[0]!.replace(/^security: /, "");
      reject(new Error(`security failed (exit ${code}): ${first.slice(0, 200)}`));
    });
    child.stdin.end(command + "\n");
  });
}

export type AddOptions = KeychainOptions & {
  service: string;
  value: string;
  /** true: no application is trusted (`-T ""`), so macOS asks on every read. */
  askOnRead?: boolean;
};

/** Add a generic password item. Never overwrites: an existing item makes it fail. */
export async function addGenericPassword(opts: AddOptions): Promise<void> {
  if (!opts.value) throw new Error("Refusing to store an empty value.");
  const words = [
    "add-generic-password",
    "-a", quoteForSecurity(KEYCHAIN_ACCOUNT),
    "-s", quoteForSecurity(opts.service),
    ...(opts.askOnRead ? ["-T", '""'] : []),
    "-w", quoteForSecurity(opts.value),
    ...(opts.keychain ? [quoteForSecurity(opts.keychain)] : []),
  ];
  await runSecurity(words.join(" "), opts.value);
}

export async function deleteGenericPassword(service: string, opts: KeychainOptions = {}): Promise<void> {
  const words = [
    "delete-generic-password",
    "-a", quoteForSecurity(KEYCHAIN_ACCOUNT),
    "-s", quoteForSecurity(service),
    ...(opts.keychain ? [quoteForSecurity(opts.keychain)] : []),
  ];
  await runSecurity(words.join(" "), undefined);
}

/** What setup:keychain and setup:roles need from Keychain; tests inject a throwaway keychain or a fake. */
export type SecretStore = {
  has(service: string): Promise<boolean>;
  get(service: string): Promise<string>;
  add(service: string, value: string, opts?: { askOnRead?: boolean }): Promise<void>;
  remove(service: string): Promise<void>;
};

export function keychainStore(opts: KeychainOptions = {}): SecretStore {
  return {
    has: async (service) => keychainHas(service, opts),
    get: async (service) => keychainPassword(service, opts),
    add: (service, value, o = {}) => addGenericPassword({ ...opts, service, value, askOnRead: o.askOnRead }),
    remove: (service) => deleteGenericPassword(service, opts),
  };
}
