// G-PII in code (build plan §3.4, review G0a L2): customer data may only be
// written to production after the user recorded the G-PII choice FOR THAT
// DATABASE (~/.config/gtm/decisions.json, key `g-pii` with host + database;
// `pnpm setup:decide g-pii …`) AND
// `pnpm check:db --pre-pii` passed against the same production database in the
// same working session. check:db --pre-pii (gate G6) records its PASS in
// ~/.config/gtm/pre-pii-pass.json (mode 600): { result, at, host, database, mac },
// `host` in exactly the form of prod.env GTM_PROD_DIRECT_HOST (target.env.directHost)
// and `mac` = HMAC-SHA256 over the other fields with the Keychain item
// gtm-pre-pii-key (G6), so a hand-written or edited file does not open the gate.
// "Same session" = that PASS is younger than PRE_PII_MAX_AGE_MS and names the
// target's host and database (G3 reading of "cùng phiên"). Both files are read
// from their fixed paths: no environment variable can point the gate at another file.
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { chmodSync, closeSync, fstatSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { type Decisions, defaultDecisionsPath, readDecisions } from "./decisions";
import { KEYCHAIN, keychainPassword } from "./keychain";

export const PRE_PII_MAX_AGE_MS = 60 * 60 * 1000;
/** ACCEPT-RISK and SCOPED keep the leaked owner password: gtm_app and gtm_backup must have been rotated this recently (G6 security S2). */
export const ROTATION_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
export const ROTATED_ROLES = ["gtm_app", "gtm_backup"] as const;
export type Rotation = { at: string; host: string; database: string; mac?: string };
export type Rotations = Partial<Record<(typeof ROTATED_ROLES)[number], Rotation>>;

/** HMAC of a rotation record with gtm-pre-pii-key (G6 re-review: like the PASS record, a hand-written entry does not count). */
export function signRotation(role: string, r: Omit<Rotation, "mac">, key: string): string {
  return createHmac("sha256", key).update(JSON.stringify(["gtm-rotation/1", role, r.at, r.host, r.database])).digest("hex");
}

/** ~/.config/gtm/rotations.json (mode 600), written by `pnpm setup:roles --rotate <role>` after a rotation succeeded. */
export function rotationsPath(): string {
  return path.join(homedir(), ".config", "gtm", "rotations.json");
}

export function readRotations(file: string = rotationsPath()): Rotations {
  let fd: number;
  try {
    fd = openSync(file, "r");
  } catch {
    return {};
  }
  try {
    const st = fstatSync(fd);
    const uid = process.getuid?.();
    if ((uid !== undefined && st.uid !== uid) || (st.mode & 0o777) !== 0o600) return {};
    const v = JSON.parse(readFileSync(fd, "utf8")) as Rotations;
    return v && typeof v === "object" ? v : {};
  } catch {
    return {};
  } finally {
    closeSync(fd);
  }
}

export function recordRotation(role: (typeof ROTATED_ROLES)[number], target: { host: string; database: string }, key: string, deps: { file?: string; now?: Date } = {}): Rotations {
  const file = deps.file ?? rotationsPath();
  const entry = { at: (deps.now ?? new Date()).toISOString(), host: target.host, database: target.database };
  const next: Rotations = { ...readRotations(file), [role]: { ...entry, mac: signRotation(role, entry, key) } };
  const dir = path.dirname(file);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = path.join(dir, `.rotations-${randomBytes(8).toString("hex")}.tmp`);
  try {
    writeFileSync(tmp, JSON.stringify(next, null, 2) + "\n", { mode: 0o600, flag: "wx" });
    chmodSync(tmp, 0o600);
    renameSync(tmp, file);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw err;
  }
  return next;
}

export function prePiiPassPath(): string {
  return path.join(homedir(), ".config", "gtm", "pre-pii-pass.json");
}

export type PrePiiPass = { result: "PASS"; at: string; host: string; database: string; mac: string };
type Unsigned = Omit<PrePiiPass, "mac">;

/** The signing key: Keychain gtm-pre-pii-key (macOS asks on each read). Fails closed when missing or short. */
export function readPrePiiKey(secret: (service: string) => string = keychainPassword): string {
  const key = secret(KEYCHAIN.prePiiKey);
  if (!key || key.length < 32) throw new Error("Keychain item gtm-pre-pii-key is missing or shorter than 32 characters. Run pnpm setup:keychain (SETUP.md phase 4).");
  return key;
}

/** HMAC-SHA256 (hex) over a fixed, versioned field order. */
export function signPass(p: Unsigned, key: string): string {
  return createHmac("sha256", key).update(JSON.stringify(["gtm-pre-pii-pass/1", p.result, p.at, p.host, p.database])).digest("hex");
}

function macMatches(p: PrePiiPass, key: string): boolean {
  const want = Buffer.from(signPass(p, key), "hex");
  const got = Buffer.from(p.mac, "hex");
  return got.length === want.length && timingSafeEqual(got, want);
}

/** Writes the signed PASS (mode 600, atomic rename, directory 700). `host` must be target.env.directHost. */
export function writePrePiiPass(target: { host: string; database: string }, key: string, deps: { file?: string; now?: Date } = {}): PrePiiPass {
  const file = deps.file ?? prePiiPassPath();
  const unsigned: Unsigned = { result: "PASS", at: (deps.now ?? new Date()).toISOString(), host: target.host, database: target.database };
  const pass: PrePiiPass = { ...unsigned, mac: signPass(unsigned, key) };
  const dir = path.dirname(file);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  const tmp = path.join(dir, `.pre-pii-${randomBytes(8).toString("hex")}.tmp`);
  try {
    writeFileSync(tmp, JSON.stringify(pass, null, 2) + "\n", { mode: 0o600, flag: "wx" });
    chmodSync(tmp, 0o600);
    renameSync(tmp, file);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw err;
  }
  return pass;
}

/** A failed check:db --pre-pii removes any earlier PASS, so it cannot be used afterwards. */
export function removePrePiiPass(file: string = prePiiPassPath()): void {
  rmSync(file, { force: true });
}

function readPass(file: string): PrePiiPass | null {
  let fd: number;
  try {
    fd = openSync(file, "r");
  } catch {
    return null;
  }
  try {
    const st = fstatSync(fd);
    const uid = process.getuid?.();
    if ((uid !== undefined && st.uid !== uid) || (st.mode & 0o777) !== 0o600) return null;
    const v = JSON.parse(readFileSync(fd, "utf8")) as Partial<PrePiiPass>;
    return v.result === "PASS" && typeof v.at === "string" && typeof v.host === "string" && typeof v.database === "string" && typeof v.mac === "string" && /^[0-9a-f]{64}$/.test(v.mac)
      ? (v as PrePiiPass)
      : null;
  } catch {
    return null;
  } finally {
    closeSync(fd);
  }
}

/**
 * Throws (with what is missing, never a value) unless G-PII is recorded and a fresh, correctly signed
 * pre-pii PASS names this database. The key is read (Keychain dialog) only when a well-formed PASS exists.
 */
export function assertPiiGate(target: { host: string; database: string }, deps: { decisions?: Decisions; passFile?: string; now?: Date; key?: () => string; rotations?: Rotations } = {}): void {
  const d = deps.decisions ?? readDecisions(defaultDecisionsPath());
  if (!d.gPii) throw new Error("Refusing to write customer data to production: no G-PII decision recorded. Run pnpm setup:decide g-pii <RESET-DONE|SCOPED|ACCEPT-RISK> (build plan §3.4).");
  if (d.gPii.host !== target.host || d.gPii.database !== target.database) throw new Error("Refusing to write customer data to production: the G-PII decision was recorded for another database.");
  const pass = readPass(deps.passFile ?? prePiiPassPath());
  const now = (deps.now ?? new Date()).getTime();
  if (!pass) throw new Error("Refusing to write customer data to production: no pnpm check:db --pre-pii PASS on record. Run it first, in this session.");
  // One Keychain read for the PASS record and the rotation records.
  const key = (deps.key ?? (() => readPrePiiKey()))();
  if (!macMatches(pass, key)) throw new Error("Refusing to write customer data to production: the check:db --pre-pii PASS is not signed with gtm-pre-pii-key. Run pnpm check:db --target production --pre-pii again.");
  const age = now - Date.parse(pass.at);
  if (!(age >= 0 && age <= PRE_PII_MAX_AGE_MS)) throw new Error("Refusing to write customer data to production: the last check:db --pre-pii PASS is older than 60 minutes. Run it again.");
  if (pass.host !== target.host || pass.database !== target.database) throw new Error("Refusing to write customer data to production: the check:db --pre-pii PASS was for another database.");
  if (d.gPii.value !== "RESET-DONE") {
    // The owner password stays leaked under ACCEPT-RISK / SCOPED: the app and backup roles must have fresh passwords.
    const rot = deps.rotations ?? readRotations();
    const t = (deps.now ?? new Date()).getTime();
    const signedOk = (r: string, x: Rotation) => {
      if (typeof x.mac !== "string" || !/^[0-9a-f]{64}$/.test(x.mac)) return false;
      return timingSafeEqual(Buffer.from(signRotation(r, x, key), "hex"), Buffer.from(x.mac, "hex"));
    };
    const stale = ROTATED_ROLES.filter((r) => {
      const x = rot[r];
      const age = x ? t - Date.parse(x.at) : NaN;
      return !x || x.host !== target.host || x.database !== target.database || !(age >= 0 && age <= ROTATION_MAX_AGE_MS) || !signedOk(r, x);
    });
    if (stale.length) {
      throw new Error(
        `Refusing to write customer data to production: under ${d.gPii.value} the passwords of ${stale.join(" and ")} must be rotated first (within 7 days): pnpm setup:roles --target production --rotate <role>, then pnpm setup:vercel-env --target production and redeploy.`,
      );
    }
  }
}
