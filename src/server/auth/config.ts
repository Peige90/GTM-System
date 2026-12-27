// Better Auth configuration (plan §3.5). Option names checked against the
// pinned better-auth 1.7.30 type definitions.
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { APIError, createAuthMiddleware, getIP } from "better-auth/api";
import { nextCookies } from "better-auth/next-js";
import { admin } from "better-auth/plugins";
import { count, eq } from "drizzle-orm";
import type { Db } from "../db/client";
import { authSchema, auth_user } from "../db/schema";
import { isEmailLocked, recordFailure, recordSuccessfulSignIn } from "./failures";
import { assertGoogleAdminSession, hasPasswordSignIn, prepareGoogleLink, recordGoogleSignUp } from "./google";
import {
  DONT_REMEMBER_SESSION_S,
  ERROR_CODES,
  GOOGLE_CALLBACK_URL,
  GOOGLE_ERROR_URL,
  GOOGLE_PROVIDER_ID,
  MAX_PENDING_ACCOUNTS,
  MESSAGES,
  PASSWORD_MAX,
  PASSWORD_MIN,
  SESSION_EXPIRES_IN_S,
  SESSION_UPDATE_AGE_S,
  SIGN_IN_RATE,
  SIGN_UP_RATE,
  accessProblem,
  hashEmail,
  type GoogleEnv,
} from "./policy";
import { DISABLED_AUTH_PATHS, ENABLED_AUTH_PATHS, GOOGLE_AUTH_PATHS } from "./registry";

export type AuthEnv = {
  baseURL: string;
  secret: string;
  /** Google sign-in (user decision 27/12); null or absent: off, and its endpoints answer 404. */
  google?: GoogleEnv | null;
};

const SOCIAL_SIGN_IN_KEYS = new Set(["provider", "callbackURL", "errorCallbackURL", "disableRedirect", "additionalData"]);

/**
 * The only /sign-in/social request the app sends (login-form / register-form):
 * Google, redirect flow, back to "/" or "/login", and `additionalData` holding
 * the Remember-me choice. No ID-token sign-in, scopes, login hints or extra
 * authorization parameters.
 */
function isAllowedSocialSignIn(body: unknown): boolean {
  if (!body || typeof body !== "object" || Array.isArray(body)) return false;
  const b = body as Record<string, unknown>;
  if (Object.keys(b).some((k) => !SOCIAL_SIGN_IN_KEYS.has(k))) return false;
  if (b.provider !== GOOGLE_PROVIDER_ID || b.callbackURL !== GOOGLE_CALLBACK_URL || b.errorCallbackURL !== GOOGLE_ERROR_URL) return false;
  if (b.additionalData === undefined) return true;
  const extra = b.additionalData;
  if (!extra || typeof extra !== "object" || Array.isArray(extra)) return false;
  const keys = Object.keys(extra);
  return keys.length === 1 && keys[0] === "rememberMe" && typeof (extra as { rememberMe: unknown }).rememberMe === "boolean";
}

/** Remember me unless the client asked not to (the checkbox is ticked by default). */
function wantsRememberMe(body: unknown): boolean {
  const extra = body && typeof body === "object" && "additionalData" in body ? body.additionalData : undefined;
  return !(extra && typeof extra === "object" && "rememberMe" in extra && extra.rememberMe === false);
}

/** OAuth tokens are not kept: the app never calls Google after sign-in. */
function withoutTokens<T extends Record<string, unknown>>(data: T): T {
  const out: Record<string, unknown> = { ...data };
  for (const k of ["accessToken", "refreshToken", "idToken"]) if (k in out) out[k] = null;
  return out as T;
}

function readEmail(body: unknown): string | null {
  if (body && typeof body === "object" && "email" in body && typeof body.email === "string") return body.email;
  return null;
}

function statusCodeOf(value: unknown): number | null {
  if (value && typeof value === "object" && "statusCode" in value && typeof value.statusCode === "number") {
    return value.statusCode;
  }
  return null;
}

/** Client IP as Better Auth resolves it (same headers as its rate limiter). */
function clientIp(ctx: { headers?: Headers; context: { options: Parameters<typeof getIP>[1] } }): string | null {
  return ctx.headers ? getIP(ctx.headers, ctx.context.options) : null;
}

function logEvent(event: string, fields: Record<string, unknown>) {
  console.warn(JSON.stringify({ event, ...fields }));
}

export function createAuth(db: Db, env: AuthEnv) {
  const google = env.google ?? null;
  const enabledPaths = new Set<string>([...ENABLED_AUTH_PATHS, ...(google ? GOOGLE_AUTH_PATHS : [])]);
  return betterAuth({
    appName: "GTM System",
    baseURL: env.baseURL,
    secret: env.secret,
    trustedOrigins: [env.baseURL],
    telemetry: { enabled: false },
    database: drizzleAdapter(db, { provider: "pg", schema: authSchema, transaction: true }),

    emailAndPassword: {
      enabled: true,
      minPasswordLength: PASSWORD_MIN,
      maxPasswordLength: PASSWORD_MAX,
      autoSignIn: false,
      requireEmailVerification: false,
      // No sendResetPassword: the app sends no email; admins set temporary passwords.
    },

    user: {
      modelName: "auth_user",
      additionalFields: {
        status: { type: "string", input: false, required: true, defaultValue: "pending" },
        mustChangePassword: { type: "boolean", input: false, required: true, defaultValue: false },
        tempPasswordExpiresAt: { type: "date", input: false, required: false },
      },
      changeEmail: { enabled: false },
      deleteUser: { enabled: false },
      // Google must vouch for the email (`email_verified`) on sign-up, on linking and on every sign-in.
      validateUserInfo: ({ user, source }) => {
        if (source.method === "oauth" && user.emailVerified !== true) {
          return { error: ERROR_CODES.googleEmailNotVerified, errorDescription: MESSAGES.googleEmailNotVerified };
        }
      },
    },
    session: {
      modelName: "auth_session",
      expiresIn: SESSION_EXPIRES_IN_S,
      updateAge: SESSION_UPDATE_AGE_S,
      // No cookie cache: a ban or revoked session takes effect on the next request.
      cookieCache: { enabled: false },
    },
    account: {
      modelName: "auth_account",
      // A Google sign-in whose verified email matches an existing account (the
      // create-admin admin included) joins that account: same user, same role
      // and status. No provider is trusted without `email_verified`. Email/
      // password rows never have emailVerified (the app sends no email), so
      // Better Auth's local check is off; the pre-registration takeover it
      // guards against is closed in prepareGoogleLink, before the link: an
      // unverified row loses its password and every session, and an admin
      // outside @gmail.com needs GOOGLE_ADMIN_SUBS.
      accountLinking: {
        enabled: true,
        trustedProviders: [],
        allowDifferentEmails: false,
        updateUserInfoOnLink: false,
        requireLocalEmailVerified: false,
      },
    },
    socialProviders: google
      ? {
          google: {
            clientId: google.clientId,
            clientSecret: google.clientSecret,
            prompt: "select_account",
            // Scopes stay the default openid, email, profile; the profile picture is not stored.
            mapProfileToUser: () => ({ image: undefined }),
          },
        }
      : {},
    // OAuth errors (state mismatch, refused account) land on the login page, which shows a fixed message per code.
    onAPIError: { errorURL: `${env.baseURL}${GOOGLE_ERROR_URL}` },
    verification: { modelName: "auth_verification" },

    rateLimit: {
      enabled: true,
      storage: "database",
      modelName: "auth_rate_limit",
      customRules: {
        "/sign-in/email": { ...SIGN_IN_RATE },
        "/sign-up/email": { ...SIGN_UP_RATE },
        "/sign-in/social": { ...SIGN_IN_RATE },
        "/callback/*": { ...SIGN_IN_RATE },
      },
    },

    advanced: {
      // Walked in order; the first header with a valid single IP wins. Vercel
      // sets x-vercel-forwarded-for itself (clients cannot override it).
      ipAddress: { ipAddressHeaders: ["x-vercel-forwarded-for", "x-forwarded-for"] },
      useSecureCookies: env.baseURL.startsWith("https://"),
      defaultCookieAttributes: { httpOnly: true, sameSite: "lax" },
      database: { generateId: "uuid" },
    },

    // Static paths answer 404 at the router; the before hook below also rejects
    // parameterised paths (e.g. /callback/:id) that disabledPaths cannot match.
    disabledPaths: google ? [...DISABLED_AUTH_PATHS] : [...DISABLED_AUTH_PATHS, "/sign-in/social"],

    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        if (!enabledPaths.has(ctx.path)) {
          throw new APIError("NOT_FOUND");
        }
        if (ctx.path === "/callback/:id" && ctx.params?.id !== GOOGLE_PROVIDER_ID) {
          throw new APIError("NOT_FOUND");
        }
        if (ctx.path === "/sign-in/social" && !isAllowedSocialSignIn(ctx.body)) {
          throw new APIError("BAD_REQUEST");
        }
        if (ctx.path === "/sign-in/email") {
          const email = readEmail(ctx.body);
          if (email && (await isEmailLocked(db, email, clientIp(ctx), env.secret))) {
            logEvent("sign_in_locked", { emailHash: hashEmail(email, env.secret) });
            throw new APIError("TOO_MANY_REQUESTS", {
              message: MESSAGES.temporarilyLocked,
              code: ERROR_CODES.temporarilyLocked,
            });
          }
        }
        if (ctx.path === "/sign-up/email") {
          const [row] = await db.select({ n: count() }).from(auth_user).where(eq(auth_user.status, "pending"));
          if ((row?.n ?? 0) >= MAX_PENDING_ACCOUNTS) {
            throw new APIError("FORBIDDEN", {
              message: MESSAGES.registrationPaused,
              code: ERROR_CODES.registrationPaused,
            });
          }
        }
      }),
      after: createAuthMiddleware(async (ctx) => {
        // Remember me through the Google round trip: Better Auth's own signed
        // "dont_remember" cookie (browser-session, httpOnly) is read back when
        // the callback sets the session cookie; ticked clears a stale one.
        if (ctx.path === "/sign-in/social" && statusCodeOf(ctx.context.returned) === null) {
          const cookie = ctx.context.authCookies.dontRememberToken;
          if (wantsRememberMe(ctx.body)) ctx.setCookie(cookie.name, "", { ...cookie.attributes, maxAge: 0 });
          else await ctx.setSignedCookie(cookie.name, "true", ctx.context.secret, cookie.attributes);
          return;
        }
        if (ctx.path === "/sign-in/email") {
          const email = readEmail(ctx.body);
          if (!email) return;
          const status = statusCodeOf(ctx.context.returned);
          if (status === 401) {
            logEvent("sign_in_failed", { emailHash: hashEmail(email, env.secret) });
            await recordFailure(db, email, clientIp(ctx), env.secret);
          } else if (status === null) {
            await recordSuccessfulSignIn(db, email, clientIp(ctx), env.secret);
          }
        }
      }),
    },

    databaseHooks: {
      user: {
        create: {
          after: async (user, ctx) => {
            if (ctx?.path === "/callback/:id") await recordGoogleSignUp(db, user);
          },
          // Gate M0.3: every self-registered user (email or Google) starts pending and banned.
          before: async (user, ctx) => {
            if (ctx?.path === "/callback/:id") {
              const [row] = await db.select({ n: count() }).from(auth_user).where(eq(auth_user.status, "pending"));
              if ((row?.n ?? 0) >= MAX_PENDING_ACCOUNTS) {
                throw new APIError("FORBIDDEN", { message: MESSAGES.registrationPaused, code: ERROR_CODES.registrationPaused });
              }
            }
            return {
              data: {
                ...user,
                role: "viewer",
                status: "pending",
                banned: true,
                banReason: "pending",
                banExpires: null,
                mustChangePassword: false,
                tempPasswordExpiresAt: null,
              },
            };
          },
        },
      },
      account: {
        create: {
          // Google: checks and cleanup run before the row is inserted; a throw means no link.
          before: async (account) => {
            if (account.providerId === GOOGLE_PROVIDER_ID) await prepareGoogleLink(db, account, google?.adminSubs ?? []);
            return { data: withoutTokens(account) };
          },
        },
        update: {
          before: async (account) => ({ data: withoutTokens(account) }),
        },
      },
      session: {
        create: {
          // Runs after the password check, so these messages only reach someone who knows the password.
          before: async (session, ctx) => {
            const [user] = await db.select().from(auth_user).where(eq(auth_user.id, session.userId));
            if (!user) throw new APIError("UNAUTHORIZED", { message: MESSAGES.invalidCredentials });
            // A Google link may have removed the password after Better Auth checked it.
            if (ctx?.path === "/sign-in/email" && !(await hasPasswordSignIn(db, user.id))) {
              throw new APIError("UNAUTHORIZED", { message: MESSAGES.invalidCredentials });
            }
            const problem = accessProblem(user, new Date());
            if (problem === "not_active") {
              throw new APIError("FORBIDDEN", { message: MESSAGES.notActive, code: ERROR_CODES.notActive });
            }
            if (problem === "temp_password_expired") {
              throw new APIError("FORBIDDEN", {
                message: MESSAGES.tempPasswordExpired,
                code: ERROR_CODES.tempPasswordExpired,
              });
            }
            if (ctx?.path === "/callback/:id") await assertGoogleAdminSession(db, user, google?.adminSubs ?? []);
            // Google sign-in with Remember me unticked: a 1-day row, like an email sign-in with rememberMe false.
            if (ctx?.path === "/callback/:id" && (await ctx.getSignedCookie(ctx.context.authCookies.dontRememberToken.name, ctx.context.secret))) {
              return { data: { ...session, expiresAt: new Date(Date.now() + DONT_REMEMBER_SESSION_S * 1000) } };
            }
          },
        },
      },
    },

    plugins: [
      admin({
        defaultRole: "viewer",
        adminRoles: ["admin"],
        allowImpersonatingAdmins: false,
        bannedUserMessage: MESSAGES.notActive,
      }),
      nextCookies(),
    ],
  });
}

export type Auth = ReturnType<typeof createAuth>;
