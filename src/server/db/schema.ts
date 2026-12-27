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
  type AnyPgColumn,
  bigint,
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  numeric,
  pgSchema,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { EVENT_TYPES } from "../../domain/timeline";
import {
  ENTITY_KINDS,
  GOAL_METRICS,
  IMPORT_BATCH_STATUSES,
  LIST_MODES,
  OUTCOMES,
  REVIEW_DECISIONS,
  STATUSES,
  sqlList,
} from "../../domain/vocab";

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
  (t) => [
    index("auth_account_userId_idx").on(t.userId),
    // One user per provider identity (a Google `sub` can never sit on two users).
    uniqueIndex("auth_account_provider_account_unique").on(t.providerId, t.accountId),
  ],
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

// ---- business data (PLAN §3.3) ----
//
// Natural keys (accounts.account_key, prospects.prospect_key) are UNIQUE
// DEFERRABLE INITIALLY DEFERRED so applyChangeSet can rename and merge in one
// transaction. Drizzle cannot declare deferrable constraints, so they live in
// the hand-written migration drizzle/0005_deferrable_keys.sql and are NOT
// declared here (drizzle-kit never sees them, so it never drops them).
// tests/integration/business-schema.test.ts reads condeferrable from the catalog.
// A deferrable constraint cannot be an ON CONFLICT target: there is no upsert
// by key; a 23505 at COMMIT becomes error_code DUPLICATE_KEY.

const inList = (column: AnyPgColumn, values: readonly string[]) => sql`${column} in (${sql.raw(sqlList(values))})`;
const textArray = (name: string) => text(name).array().notNull().default(sql`'{}'::text[]`);

export const accounts = gtm.table(
  "accounts",
  {
    id: uuidPk(),
    accountKey: text("account_key").notNull(),
    company: text("company"),
    segment: text("segment"),
    website: text("website"),
    linkedinCompany: text("linkedin_company"),
    country: text("country"),
    region: text("region"),
    city: text("city"),
    industry: text("industry"),
    subSegment: text("sub_segment"),
    sizeBand: text("size_band"),
    employeesRaw: text("employees_raw"),
    revenueRaw: text("revenue_raw"),
    accountType: text("account_type"),
    businessLine: text("business_line"),
    priorSmartdevHistory: text("prior_smartdev_history"),
    /** The account's own status (Excel "Status" at migration; D4; setStatus). */
    ownStatus: text("own_status").notNull().default("Target"),
    /** Rolled up: max(own_status, prospects' status) — rollup(). */
    status: text("status").notNull().default("Target"),
    outcome: text("outcome"),
    priorityTier: text("priority_tier"),
    fitScore: text("fit_score"),
    ownerPic: text("owner_pic"),
    channelLeadSource: text("channel_lead_source"),
    firstTouch: date("first_touch"),
    /** The account's own last touch (Excel "Last touch"). */
    ownLastTouch: date("own_last_touch"),
    /** Rolled up: max(own_last_touch, prospects' last_touch). */
    lastTouch: date("last_touch"),
    nextAction: text("next_action"),
    nextActionDue: date("next_action_due"),
    whyNowSignal: text("why_now_signal"),
    outreachAngle: text("outreach_angle"),
    directoryProfile: text("directory_profile"),
    notes: text("notes"),
    sources: textArray("sources"),
    dataFlags: textArray("data_flags"),
    lockedFields: textArray("locked_fields"),
    /** Deterministic engine order (D5), assigned in write_workbook order at migration. */
    seq: bigint("seq", { mode: "number" }).notNull(),
    createdAt: timestamp("created_at", tz).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", tz).defaultNow().notNull(),
  },
  (t) => [
    check("accounts_own_status", inList(t.ownStatus, STATUSES)),
    check("accounts_status", inList(t.status, STATUSES)),
    check("accounts_outcome", sql`${t.outcome} is null or ${inList(t.outcome, OUTCOMES)}`),
    check("accounts_account_key_nonempty", sql`${t.accountKey} <> ''`),
    index("accounts_country_idx").on(t.country),
    index("accounts_region_idx").on(t.region),
    index("accounts_industry_idx").on(t.industry),
    index("accounts_size_band_idx").on(t.sizeBand),
    index("accounts_status_idx").on(t.status),
    index("accounts_outcome_idx").on(t.outcome),
    index("accounts_business_line_idx").on(t.businessLine),
    index("accounts_last_touch_idx").on(t.lastTouch),
    index("accounts_next_action_due_idx").on(t.nextActionDue),
  ],
);

export const prospects = gtm.table(
  "prospects",
  {
    id: uuidPk(),
    prospectKey: text("prospect_key").notNull(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id),
    fullName: text("full_name"),
    title: text("title"),
    seniority: text("seniority"),
    buyingRole: text("buying_role"),
    email: text("email"),
    phone: text("phone"),
    linkedin: text("linkedin"),
    status: text("status").notNull().default("Target"),
    outcome: text("outcome"),
    meetingDate: date("meeting_date"),
    lastTouch: date("last_touch"),
    channel: text("channel"),
    ownerPic: text("owner_pic"),
    nextAction: text("next_action"),
    nextActionDue: date("next_action_due"),
    notes: text("notes"),
    sources: textArray("sources"),
    dataFlags: textArray("data_flags"),
    lockedFields: textArray("locked_fields"),
    seq: bigint("seq", { mode: "number" }).notNull(),
    createdAt: timestamp("created_at", tz).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", tz).defaultNow().notNull(),
  },
  (t) => [
    check("prospects_status", inList(t.status, STATUSES)),
    check("prospects_outcome", sql`${t.outcome} is null or ${inList(t.outcome, OUTCOMES)}`),
    check("prospects_prospect_key_nonempty", sql`${t.prospectKey} <> ''`),
    index("prospects_account_id_idx").on(t.accountId),
    index("prospects_status_idx").on(t.status),
    index("prospects_outcome_idx").on(t.outcome),
    index("prospects_last_touch_idx").on(t.lastTouch),
    index("prospects_next_action_due_idx").on(t.nextActionDue),
  ],
);

/** Read-only in Phase 1. 51 of 368 deals have no Deal ID (PLAN §1): unique only when present. */
export const deals = gtm.table(
  "deals",
  {
    id: uuidPk(),
    dealId: text("deal_id"),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id),
    dealName: text("deal_name"),
    stageHubspot: text("stage_hubspot"),
    outcome: text("outcome"),
    amountUsd: numeric("amount_usd"),
    projectType: text("project_type"),
    service: text("service"),
    industryHubspot: text("industry_hubspot"),
    market: text("market"),
    leadSource: text("lead_source"),
    createDate: date("create_date"),
    closeDate: date("close_date"),
    lostReasonCategory: text("lost_reason_category"),
    lostReasonDetail: text("lost_reason_detail"),
    owner: text("owner"),
    contactEmail: text("contact_email"),
    source: text("source"),
    seq: bigint("seq", { mode: "number" }).notNull(),
  },
  (t) => [
    uniqueIndex("deals_deal_id_unique").on(t.dealId).where(sql`${t.dealId} is not null`),
    index("deals_account_id_idx").on(t.accountId),
  ],
);

/** Campaign = tag with optional dates; running/upcoming/done is derived from the dates in APP_TIMEZONE, not stored. */
export const campaignTags = gtm.table(
  "campaign_tags",
  {
    id: uuidPk(),
    name: text("name").notNull().unique(),
    startDate: date("start_date"),
    endDate: date("end_date"),
    createdAt: timestamp("created_at", tz).defaultNow().notNull(),
  },
  (t) => [
    check("campaign_tags_name_nonempty", sql`btrim(${t.name}) <> ''`),
    check("campaign_tags_dates", sql`${t.endDate} is null or (${t.startDate} is not null and ${t.endDate} >= ${t.startDate})`),
  ],
);

export const accountTags = gtm.table(
  "account_tags",
  {
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    tagId: uuid("tag_id")
      .notNull()
      .references(() => campaignTags.id),
  },
  (t) => [primaryKey({ columns: [t.accountId, t.tagId] }), index("account_tags_tag_id_idx").on(t.tagId)],
);

export const prospectTags = gtm.table(
  "prospect_tags",
  {
    prospectId: uuid("prospect_id")
      .notNull()
      .references(() => prospects.id, { onDelete: "cascade" }),
    tagId: uuid("tag_id")
      .notNull()
      .references(() => campaignTags.id),
  },
  (t) => [primaryKey({ columns: [t.prospectId, t.tagId] }), index("prospect_tags_tag_id_idx").on(t.tagId)],
);

/** Who changed a campaign and when (PLAN M3b campaigns). Append-only for gtm_app. */
export const campaignAudit = gtm.table(
  "campaign_audit",
  {
    id: uuidPk(),
    tagId: uuid("tag_id")
      .notNull()
      .references(() => campaignTags.id),
    field: text("field").notNull(),
    oldValue: text("old_value"),
    newValue: text("new_value"),
    actorUserId: uuid("actor_user_id"),
    createdAt: timestamp("created_at", tz).defaultNow().notNull(),
  },
  (t) => [index("campaign_audit_tag_id_idx").on(t.tagId)],
);

/** Keys of accounts merged into this one (PLAN §3.3). One owner per alias. */
export const accountAliases = gtm.table("account_aliases", {
  aliasKey: text("alias_key").primaryKey(),
  accountId: uuid("account_id")
    .notNull()
    .references(() => accounts.id, { onDelete: "cascade" }),
  createdAt: timestamp("created_at", tz).defaultNow().notNull(),
  reason: text("reason"),
});

/** LinkedIn / email of prospects merged into this one (D16). */
export const prospectAliases = gtm.table(
  "prospect_aliases",
  {
    kind: text("kind").notNull(),
    value: text("value").notNull(),
    prospectId: uuid("prospect_id")
      .notNull()
      .references(() => prospects.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", tz).defaultNow().notNull(),
  },
  (t) => [primaryKey({ columns: [t.kind, t.value] }), check("prospect_aliases_kind", sql`${t.kind} in ('li', 'email')`)],
);

/** Column choice per user and list mode. Written outside the business write lock (PLAN Principle 1). Access group. */
export const viewPreferences = gtm.table(
  "view_preferences",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => auth_user.id, { onDelete: "cascade" }),
    mode: text("mode").notNull(),
    columns: jsonb("columns").$type<string[]>().notNull(),
    updatedAt: timestamp("updated_at", tz).defaultNow().notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.mode] }), check("view_preferences_mode", inList(t.mode, LIST_MODES))],
);

/** Import batches; also the migrated "Lịch sử gộp" rows (LOG_COLS, PY 391). */
export const importBatches = gtm.table(
  "import_batches",
  {
    id: uuidPk(),
    // LOG_COLS
    runAt: timestamp("run_at", tz),
    fileName: text("file_name"),
    llmSource: text("llm_source"),
    rowsRead: integer("rows_read"),
    accountsNew: integer("accounts_new"),
    accountsMatched: integer("accounts_matched"),
    prospectsNew: integer("prospects_new"),
    prospectsMatched: integer("prospects_matched"),
    reviewPairs: integer("review_pairs"),
    rowsSkipped: integer("rows_skipped"),
    note: text("note"),
    // app
    createdBy: uuid("created_by"),
    createdAt: timestamp("created_at", tz).defaultNow().notNull(),
    status: text("status").notNull(),
    stagedRows: jsonb("staged_rows"),
    mapping: jsonb("mapping"),
    sourceLabel: text("source_label"),
    tagId: uuid("tag_id").references(() => campaignTags.id),
    previewSummary: jsonb("preview_summary"),
    previewDataVersion: bigint("preview_data_version", { mode: "number" }),
    skippedRows: jsonb("skipped_rows"),
    /** Sanitized code only (errors.ts), never a data value. */
    errorCode: text("error_code"),
  },
  (t) => [
    check("import_batches_status", inList(t.status, IMPORT_BATCH_STATUSES)),
    // Staged rows hold PII: gone once committed or expired (PLAN M3b, M0.9).
    check("import_batches_no_rows_when_done", sql`${t.status} not in ('committed', 'expired') or ${t.stagedRows} is null`),
    check("import_batches_error_code", sql`${t.errorCode} is null or ${t.errorCode} ~ '^[A-Z][A-Z0-9_]{0,63}$'`),
    index("import_batches_status_created_idx").on(t.status, t.createdAt),
  ],
);

export const timelineEvents = gtm.table(
  "timeline_events",
  {
    id: uuidPk(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id),
    prospectId: uuid("prospect_id").references(() => prospects.id),
    type: text("type").notNull(),
    payload: jsonb("payload").notNull(),
    sourceLabel: text("source_label").notNull(),
    importBatchId: uuid("import_batch_id").references(() => importBatches.id),
    /** `user:<id>`, `migration`, or `ai:<client>`; no FK (history survives user deletes). */
    actor: text("actor").notNull(),
    createdAt: timestamp("created_at", tz).defaultNow().notNull(),
    /** Research only (D15). */
    contentHash: text("content_hash"),
    /** A duplicate research entry after a merge points at the older one and is hidden (§3.3). */
    supersededBy: uuid("superseded_by").references((): AnyPgColumn => timelineEvents.id),
    /** Soft delete; note / research only. */
    deletedAt: timestamp("deleted_at", tz),
  },
  (t) => [
    check("timeline_events_type", inList(t.type, EVENT_TYPES)),
    check("timeline_events_source_label", sql`btrim(${t.sourceLabel}) <> ''`),
    check(
      "timeline_events_actor",
      sql`${t.actor} = 'migration' or ${t.actor} ~ '^user:[0-9a-f-]{36}$' or ${t.actor} ~ '^ai:[a-z0-9][a-z0-9._-]{0,39}$'`,
    ),
    check("timeline_events_content_hash", sql`(${t.contentHash} is not null) = (${t.type} = 'research')`),
    check("timeline_events_deleted", sql`${t.deletedAt} is null or ${t.type} in ('note', 'research')`),
    check("timeline_events_superseded", sql`${t.supersededBy} is null or ${t.type} = 'research'`),
    index("timeline_events_account_created_idx").on(t.accountId, t.createdAt.desc()),
    // Prospect timeline panel, per-prospect status history, and the RESTRICT FK check when a merge deletes a prospect.
    index("timeline_events_prospect_created_idx").on(t.prospectId, t.createdAt.desc()),
    index("timeline_events_research_hash_idx").on(t.accountId, t.prospectId, t.contentHash),
    index("timeline_events_type_created_idx").on(t.type, t.createdAt),
  ],
);

/** Every source that produced the content of a research entry (D15). */
export const researchSources = gtm.table(
  "research_sources",
  {
    eventId: uuid("event_id")
      .notNull()
      .references(() => timelineEvents.id, { onDelete: "cascade" }),
    sourceLabel: text("source_label").notNull(),
    importBatchId: uuid("import_batch_id").references(() => importBatches.id),
    observedAt: timestamp("observed_at", tz).defaultNow().notNull(),
  },
  (t) => [primaryKey({ columns: [t.eventId, t.sourceLabel] }), index("research_sources_observed_at_idx").on(t.observedAt)],
);

const pairA = sql`coalesce(a_account_id, a_prospect_id)`;
const pairB = sql`coalesce(b_account_id, b_prospect_id)`;

/** Typed merge reviews (PLAN §3.3, D8). Snapshots keep history readable after B is merged and deleted. */
export const mergeReviews = gtm.table(
  "merge_reviews",
  {
    id: uuidPk(),
    kind: text("kind").notNull(),
    reason: text("reason"),
    decision: text("decision").notNull().default("pending"),
    detectedAt: timestamp("detected_at", tz).defaultNow().notNull(),
    decidedAt: timestamp("decided_at", tz),
    /** User id; no FK (business group must restore without the access tables). */
    decidedBy: uuid("decided_by"),
    aAccountId: uuid("a_account_id").references(() => accounts.id, { onDelete: "set null" }),
    bAccountId: uuid("b_account_id").references(() => accounts.id, { onDelete: "set null" }),
    aProspectId: uuid("a_prospect_id").references(() => prospects.id, { onDelete: "set null" }),
    bProspectId: uuid("b_prospect_id").references(() => prospects.id, { onDelete: "set null" }),
    aKey: text("a_key").notNull(),
    bKey: text("b_key").notNull(),
    aLabel: text("a_label").notNull(),
    bLabel: text("b_label").notNull(),
  },
  (t) => [
    check("merge_reviews_kind", inList(t.kind, ENTITY_KINDS)),
    check("merge_reviews_decision", inList(t.decision, REVIEW_DECISIONS)),
    check(
      "merge_reviews_typed_ids",
      sql`(${t.kind} = 'account' and ${t.aProspectId} is null and ${t.bProspectId} is null)
       or (${t.kind} = 'prospect' and ${t.aAccountId} is null and ${t.bAccountId} is null)`,
    ),
    // PY dedups by unordered pair (852). Rows whose ids were nulled must not collide (least(x, NULL) = x).
    uniqueIndex("merge_reviews_open_pair_unique")
      .on(t.kind, sql`least(${pairA}, ${pairB})`, sql`greatest(${pairA}, ${pairB})`)
      .where(sql`decision in ('pending', 'no') and ${pairA} is not null and ${pairB} is not null`),
    index("merge_reviews_decision_idx").on(t.decision),
  ],
);

/** Sheet "Sources" (PY 452-461): `source` rows and the `excluded` (File / Lý do) block. */
export const sources = gtm.table(
  "sources",
  {
    id: uuidPk(),
    kind: text("kind").notNull(),
    /** "Source" (kind source) or "File" (kind excluded). */
    name: text("name").notNull(),
    type: text("type"),
    rowsUsed: text("rows_used"),
    trust: text("trust"),
    link: text("link"),
    note: text("note"),
    /** "Lý do" (kind excluded). */
    reason: text("reason"),
    seq: bigint("seq", { mode: "number" }).notNull(),
    createdAt: timestamp("created_at", tz).defaultNow().notNull(),
  },
  (t) => [check("sources_kind", sql`${t.kind} in ('source', 'excluded')`)],
);

/** Monthly targets (period YYYY-MM) and the pipeline target (period YYYY). Seeded by pnpm seed-goals. */
export const goals = gtm.table(
  "goals",
  {
    period: text("period").notNull(),
    metric: text("metric").notNull(),
    target: numeric("target").notNull(),
    actualOverride: numeric("actual_override"),
    isDraft: boolean("is_draft").notNull().default(true),
    updatedBy: uuid("updated_by"),
    updatedAt: timestamp("updated_at", tz).defaultNow().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.period, t.metric] }),
    check("goals_metric", inList(t.metric, GOAL_METRICS)),
    check("goals_period", sql`${t.period} ~ '^[0-9]{4}(-(0[1-9]|1[0-2]))?$'`),
    check("goals_period_shape", sql`(${t.metric} = 'pipeline') = (${t.period} ~ '^[0-9]{4}$')`),
    check("goals_target_nonnegative", sql`${t.target} >= 0`),
  ],
);

/** Every goal edit (PLAN M3b goals). Append-only for gtm_app. */
export const goalAudit = gtm.table(
  "goal_audit",
  {
    id: uuidPk(),
    period: text("period").notNull(),
    metric: text("metric").notNull(),
    field: text("field").notNull(),
    oldValue: text("old_value"),
    newValue: text("new_value"),
    actorUserId: uuid("actor_user_id"),
    createdAt: timestamp("created_at", tz).defaultNow().notNull(),
  },
  (t) => [index("goal_audit_period_metric_idx").on(t.period, t.metric)],
);
