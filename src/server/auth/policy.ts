// Pure auth policy: values and rules shared by the Better Auth config, the
// guards, the scripts and the tests. No I/O here.
import { createHmac } from "node:crypto";

export const PASSWORD_MIN = 12;
export const PASSWORD_MAX = 128;

/**
 * "Remember me" ticked (the default, user decision 27/12): the session lives 30
 * days and is extended by SESSION_UPDATE_AGE_S on use. Unticked: Better Auth's
 * own "don't remember" mode, a browser-session cookie and a 1-day session row
 * that is not extended.
 */
export const SESSION_EXPIRES_IN_S = 30 * 24 * 60 * 60;
export const SESSION_UPDATE_AGE_S = 24 * 60 * 60;
/** Session row lifetime when "Remember me" is unticked (Better Auth uses the same 1 day for email sign-in). */
export const DONT_REMEMBER_SESSION_S = 24 * 60 * 60;
/** Absolute session lifetime: the guard refuses a session created longer ago than this, however often it was extended. */
export const MAX_SESSION_AGE_MS = 90 * 24 * 60 * 60 * 1000;

export const SIGN_IN_RATE = { window: 60, max: 5 } as const;
export const SIGN_UP_RATE = { window: 600, max: 3 } as const;

export const MAX_PENDING_ACCOUNTS = 30;

// ---- Google sign-in (user decision 27/12) ----

export const GOOGLE_PROVIDER_ID = "google";
/** The only redirect targets a Google sign-in may ask for (checked in the before hook). */
export const GOOGLE_CALLBACK_URL = "/";
export const GOOGLE_ERROR_URL = "/login";

export type GoogleEnv = {
  clientId: string;
  clientSecret: string;
  /** Google account ids (`sub`) allowed to be linked into an admin whose email is not @gmail.com. */
  adminSubs?: readonly string[];
};

/** A Google `sub`: digits only. */
export const GOOGLE_SUB_RE = /^\d{5,40}$/;

/** GOOGLE_ADMIN_SUBS: comma-separated Google `sub` values; anything that is not one is dropped. */
export function parseGoogleAdminSubs(value: string | undefined): string[] {
  return (value ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter((s) => GOOGLE_SUB_RE.test(s));
}

/** Google sign-in is on only when both variables are set (server-only, never sent to the browser). */
export function readGoogleEnv(env: Record<string, string | undefined>): GoogleEnv | null {
  const clientId = env.GOOGLE_CLIENT_ID?.trim();
  const clientSecret = env.GOOGLE_CLIENT_SECRET?.trim();
  return clientId && clientSecret ? { clientId, clientSecret, adminSubs: parseGoogleAdminSubs(env.GOOGLE_ADMIN_SUBS) } : null;
}

/**
 * Implicit linking of Google into an admin account (security review 27/12):
 * a consumer Gmail address is owned by that Google account, so its verified
 * email is proof enough; any other domain (e.g. a Workspace domain whose
 * mailbox could be recreated by its owner) needs the Google `sub` on the
 * GOOGLE_ADMIN_SUBS allowlist.
 */
export function mayLinkGoogleToAdmin(email: string, sub: string, adminSubs: readonly string[] = []): boolean {
  return normalizeEmail(email).endsWith("@gmail.com") || adminSubs.includes(sub);
}

export const USER_STATUSES = ["pending", "approved", "disabled"] as const;
export type UserStatus = (typeof USER_STATUSES)[number];

export const USER_ROLES = ["admin", "viewer"] as const;
export type UserRole = (typeof USER_ROLES)[number];

export const AUDIT_ACTOR_KINDS = ["user", "system", "script"] as const;
export type AuditActorKind = (typeof AUDIT_ACTOR_KINDS)[number];

/** Messages shown to the user. Wrong email and wrong password share one message. */
export const MESSAGES = {
  invalidCredentials: "Invalid email or password.",
  notActive: "Your account is pending approval or has been disabled.",
  tempPasswordExpired: "Your temporary password has expired. Ask an admin to set a new one.",
  temporarilyLocked: "This account is temporarily locked after too many failed sign-ins. Try again later.",
  registrationPaused: "Registration is temporarily paused. Please try again later.",
  passwordChangeLocked: "Too many wrong current passwords. Try again in 15 minutes.",
  googleEmailNotVerified: "Google has not verified this email address.",
  googleAdminLinkRefused: "This Google account cannot be linked to an admin account. Sign in with your password.",
} as const;

/** Error codes returned in Better Auth error bodies. */
export const ERROR_CODES = {
  notActive: "ACCOUNT_NOT_ACTIVE",
  tempPasswordExpired: "TEMP_PASSWORD_EXPIRED",
  temporarilyLocked: "TEMPORARILY_LOCKED",
  registrationPaused: "REGISTRATION_PAUSED",
  googleEmailNotVerified: "GOOGLE_EMAIL_NOT_VERIFIED",
  googleAdminLinkRefused: "GOOGLE_ADMIN_LINK_REFUSED",
} as const;

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

/**
 * HMAC-SHA256 of the normalized email, keyed with BETTER_AUTH_SECRET. Used as
 * the key of `auth_failures` and in logs; without the key it cannot be
 * reversed by hashing a list of known emails.
 */
export function hashEmail(email: string, key: string): string {
  return keyedHash(normalizeEmail(email), key);
}

/** Same keyed hash for a client IP, so `auth_failures` holds no raw IPs. */
export function hashIp(ip: string, key: string): string {
  return keyedHash(`ip:${ip}`, key);
}

function keyedHash(value: string, key: string): string {
  if (!key || key.length < 32) throw new Error("The hash key (BETTER_AUTH_SECRET) must be at least 32 characters.");
  return createHmac("sha256", key).update(value).digest("hex");
}

// ---- Per-email lockout (§3.5) ----
// Two counters per email: one per (email, client IP) that locks fast, and one
// across all IPs that locks only at a much higher count. A single attacker IP
// therefore cannot lock a real user (or the admin) out from their own IP.

/** Failures from one IP inside the window that lock the email for that IP. */
export const FAILURE_LIMIT = 10;
/** Failures from all IPs inside the window that lock the email everywhere. */
export const GLOBAL_FAILURE_LIMIT = 50;
export const GLOBAL_SCOPE = "global";
/** A bucket that signed in successfully this recently is exempt from the global lock. */
export const TRUSTED_IP_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

/** Wrong current passwords on the change-password form: 5 in 15 minutes lock it for 15 minutes. */
export const PWCHANGE_SCOPE = "pwchange";
export const PWCHANGE_FAILURE_LIMIT = 5;
export const FAILURE_WINDOW_MS = 15 * 60 * 1000;
export const BASE_LOCK_MS = 15 * 60 * 1000;
export const MAX_LOCK_MS = 24 * 60 * 60 * 1000;
export const MAX_ADMIN_LOCK_MS = 60 * 60 * 1000;

export type FailureState = {
  count: number;
  firstAt: Date;
  lockedUntil: Date | null;
  lockLevel: number;
};

export function isLocked(state: Pick<FailureState, "lockedUntil"> | null | undefined, now: Date): boolean {
  return !!state?.lockedUntil && state.lockedUntil.getTime() > now.getTime();
}

export function lockDurationMs(lockLevel: number, isAdmin: boolean): number {
  const cap = isAdmin ? MAX_ADMIN_LOCK_MS : MAX_LOCK_MS;
  // 2^lockLevel grows past any cap quickly; clamp the exponent to avoid Infinity.
  return Math.min(BASE_LOCK_MS * 2 ** Math.min(lockLevel, 20), cap);
}

/**
 * Next state of one counter after one failed sign-in. `limit` failures inside
 * `FAILURE_WINDOW_MS` lock for 15 minutes; each later lock doubles,
 * capped at 24 hours (1 hour for admins). The lock level resets only when the
 * row is deleted (successful sign-in, unlock script, create-admin).
 */
export function nextFailureState(
  prev: FailureState | null,
  now: Date,
  isAdmin: boolean,
  limit: number = FAILURE_LIMIT,
): FailureState {
  const inWindow = !!prev && now.getTime() - prev.firstAt.getTime() < FAILURE_WINDOW_MS;
  const count = inWindow ? prev.count + 1 : 1;
  const firstAt = inWindow ? prev.firstAt : now;
  const lockLevel = prev?.lockLevel ?? 0;
  if (count >= limit) {
    return {
      count: 0,
      firstAt: now,
      lockedUntil: new Date(now.getTime() + lockDurationMs(lockLevel, isAdmin)),
      lockLevel: lockLevel + 1,
    };
  }
  return { count, firstAt, lockedUntil: prev?.lockedUntil ?? null, lockLevel };
}

/** Whether a user row may hold a session right now. */
export function accessProblem(
  user: {
    status: string;
    banned: boolean | null;
    mustChangePassword: boolean;
    /** A Date from the database, or an ISO string when it came through JSON. */
    tempPasswordExpiresAt: Date | string | null;
  },
  now: Date,
): "not_active" | "temp_password_expired" | null {
  if (user.status !== "approved" || user.banned) return "not_active";
  if (user.mustChangePassword && user.tempPasswordExpiresAt) {
    const expires = new Date(user.tempPasswordExpiresAt).getTime();
    // An unparseable expiry counts as expired (fail closed).
    if (!(expires > now.getTime())) return "temp_password_expired";
  }
  return null;
}
