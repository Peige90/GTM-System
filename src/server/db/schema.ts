// Database schema (plan §3.3). Every table lives in the `gtm` Postgres schema.
//
// The Better Auth tables (auth_*) were generated from the pinned Better Auth
// 1.7.30 options with its Drizzle schema generator (adapter `schemaName: "gtm"`,
// `generateId: "uuid"`, admin plugin, database rate limit), then adjusted:
// timestamps use `timestamptz`, status/role get CHECK constraints, and the
// relations block (drizzle-orm v1 only) is dropped because joins are off.
// Property names must stay as generated: the Drizzle adapter maps Better Auth
// field names to these keys.
import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgSchema,
  primaryKey,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";

export const gtm = pgSchema("gtm");

const tz = { withTimezone: true } as const;
const uuidPk = () => uuid("id").default(sql`pg_catalog.gen_random_uuid()`).primaryKey();

// ---- app ----

/** Single row (id = 1), inserted by the migration. `environment` is set by db:migrate / test setup, never by the migration. */
export const appMeta = gtm.table(
  "app_meta",
  {
    id: integer("id").primaryKey().default(1),
    dataVersion: bigint("data_version", { mode: "number" }).notNull().default(0),
    environment: text("environment"),
  },
  (t) => [
    check("app_meta_singleton", sql`${t.id} = 1`),
    check("app_meta_environment", sql`${t.environment} in ('production', 'local', 'test')`),
  ],
);

// ---- Better Auth ----

export const auth_user = gtm.table(
  "auth_user",
  {
    id: uuidPk(),
    name: text("name").notNull(),
    email: text("email").notNull().unique(),
    emailVerified: boolean("email_verified").default(false).notNull(),
    image: text("image"),
    createdAt: timestamp("created_at", tz).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", tz)
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
    // admin plugin
    role: text("role").default("viewer").notNull(),
    banned: boolean("banned").default(true).notNull(),
    banReason: text("ban_reason"),
    banExpires: timestamp("ban_expires", tz),
    // app
    status: text("status").default("pending").notNull(),
    mustChangePassword: boolean("must_change_password").default(false).notNull(),
    tempPasswordExpiresAt: timestamp("temp_password_expires_at", tz),
  },
  (t) => [
    check("auth_user_status", sql`${t.status} in ('pending', 'approved', 'disabled')`),
    check("auth_user_role", sql`${t.role} in ('admin', 'viewer')`),
    // Invariant (§3.5): status in {pending, disabled} <=> banned.
    check("auth_user_status_ban", sql`(${t.status} <> 'approved') = ${t.banned}`),
    // Bans never expire (§3.5): an expiring ban is lifted automatically at sign-in.
    check("auth_user_no_ban_expiry", sql`${t.banExpires} is null`),
  ],
);

export const auth_session = gtm.table(
  "auth_session",
  {
    id: uuidPk(),
    expiresAt: timestamp("expires_at", tz).notNull(),
    token: text("token").notNull().unique(),
    createdAt: timestamp("created_at", tz).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", tz)
      .$onUpdate(() => new Date())
      .notNull(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    userId: uuid("user_id")
      .notNull()
      .references(() => auth_user.id, { onDelete: "cascade" }),
    impersonatedBy: text("impersonated_by"),
  },
  (t) => [index("auth_session_userId_idx").on(t.userId)],
);

export const auth_account = gtm.table(
  "auth_account",
  {
    id: uuidPk(),
    accountId: text("account_id").notNull(),
    providerId: text("provider_id").notNull(),
    userId: uuid("user_id")
      .notNull()
      .references(() => auth_user.id, { onDelete: "cascade" }),
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    idToken: text("id_token"),
    accessTokenExpiresAt: timestamp("access_token_expires_at", tz),
    refreshTokenExpiresAt: timestamp("refresh_token_expires_at", tz),
    scope: text("scope"),
    password: text("password"),
    createdAt: timestamp("created_at", tz).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", tz)
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (t) => [index("auth_account_userId_idx").on(t.userId)],
);

export const auth_verification = gtm.table(
  "auth_verification",
  {
    id: uuidPk(),
    identifier: text("identifier").notNull(),
    value: text("value").notNull(),
    expiresAt: timestamp("expires_at", tz).notNull(),
    createdAt: timestamp("created_at", tz).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", tz)
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (t) => [index("auth_verification_identifier_idx").on(t.identifier)],
);

export const auth_rate_limit = gtm.table("auth_rate_limit", {
  id: uuidPk(),
  key: text("key").notNull().unique(),
  count: integer("count").notNull(),
  lastRequest: bigint("last_request", { mode: "number" }).notNull(),
});

// ---- access-control tables owned by the app ----

/**
 * Failed sign-ins per email (§3.5). `email_hash` is the keyed hash of the
 * normalized email, never the email itself. `scope` is `global` (all IPs),
 * `ip:<keyed hash of the client IP>`, or `pwchange` (wrong current password
 * on the change-password form).
 */
export const authFailures = gtm.table(
  "auth_failures",
  {
    emailHash: text("email_hash").notNull(),
    scope: text("scope").notNull().default("global"),
    count: integer("count").notNull().default(0),
    firstAt: timestamp("first_at", tz).notNull().defaultNow(),
    lockedUntil: timestamp("locked_until", tz),
    /** Number of locks so far; the next lock lasts 15 min * 2^lock_level (capped). */
    lockLevel: integer("lock_level").notNull().default(0),
  },
  (t) => [
    primaryKey({ columns: [t.emailHash, t.scope] }),
    check(
      "auth_failures_scope",
      sql`${t.scope} = 'global' or ${t.scope} = 'pwchange' or ${t.scope} like 'ip:%'`,
    ),
  ],
);

/**
 * IP buckets (Better Auth's, i.e. IPv6 /64) that signed in successfully for an
 * email. A recently trusted bucket is exempt from the global per-email lock,
 * so an attacker spraying failures from many IPs cannot lock the owner out.
 * Keyed hashes only. Cron deletes rows older than 30 days.
 */
export const authTrustedIps = gtm.table(
  "auth_trusted_ips",
  {
    emailHash: text("email_hash").notNull(),
    ipHash: text("ip_hash").notNull(),
    lastSuccessAt: timestamp("last_success_at", tz).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.emailHash, t.ipHash] })],
);

/** Every Users-page, cron and Mac-script action (§3.3). No FK to auth_user so history survives deletes. */
export const userAudit = gtm.table(
  "user_audit",
  {
    id: uuidPk(),
    actorKind: text("actor_kind").notNull(),
    actorUserId: uuid("actor_user_id"),
    action: text("action").notNull(),
    targetUserId: uuid("target_user_id"),
    targetLabel: text("target_label"),
    detail: jsonb("detail").$type<Record<string, unknown>>(),
    createdAt: timestamp("created_at", tz).defaultNow().notNull(),
  },
  (t) => [
    check("user_audit_actor_kind", sql`${t.actorKind} in ('user', 'system', 'script')`),
    check("user_audit_actor_user", sql`(${t.actorKind} = 'user') = (${t.actorUserId} is not null)`),
    index("user_audit_created_at_idx").on(t.createdAt),
  ],
);

/** Tables passed to the Better Auth Drizzle adapter, keyed by Better Auth model name. */
export const authSchema = { auth_user, auth_session, auth_account, auth_verification, auth_rate_limit };
