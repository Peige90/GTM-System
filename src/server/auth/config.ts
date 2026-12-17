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
import {
  ERROR_CODES,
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
} from "./policy";
import { DISABLED_AUTH_PATHS, ENABLED_AUTH_PATHS } from "./registry";

export type AuthEnv = {
  baseURL: string;
  secret: string;
};

const enabledPaths = new Set<string>(ENABLED_AUTH_PATHS);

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
      accountLinking: { enabled: false },
    },
    verification: { modelName: "auth_verification" },

    rateLimit: {
      enabled: true,
      storage: "database",
      modelName: "auth_rate_limit",
      customRules: {
        "/sign-in/email": { ...SIGN_IN_RATE },
        "/sign-up/email": { ...SIGN_UP_RATE },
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
    disabledPaths: [...DISABLED_AUTH_PATHS],

    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        if (!enabledPaths.has(ctx.path)) {
          throw new APIError("NOT_FOUND");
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
          // Gate M0.3: every self-registered user starts pending and banned.
          before: async (user) => ({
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
          }),
        },
      },
      session: {
        create: {
          // Runs after the password check, so these messages only reach someone who knows the password.
          before: async (session) => {
            const [user] = await db.select().from(auth_user).where(eq(auth_user.id, session.userId));
            if (!user) throw new APIError("UNAUTHORIZED", { message: MESSAGES.invalidCredentials });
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
