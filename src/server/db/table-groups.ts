// The two table groups used when restoring (PLAN §3.3 "Hai nhóm bảng", M0.10).
// Restoring business data must never touch the live access-control tables.
// Every table of the gtm schema belongs to exactly one group (or is app_meta);
// tests/unit/table-groups.test.ts fails when a new table is not classified.

/**
 * Business data, restored from a backup / child branch (docs/operations.md §1).
 * Its user-id columns (decided_by, created_by, actor, updated_by, actor_user_id)
 * have no FK, so it restores without the access tables.
 */
export const BUSINESS_TABLES: readonly string[] = [
  "accounts",
  "prospects",
  "deals",
  "campaign_tags",
  "account_tags",
  "prospect_tags",
  "campaign_audit",
  "account_aliases",
  "prospect_aliases",
  "import_batches",
  "timeline_events",
  "research_sources",
  "merge_reviews",
  "sources",
  "goals",
  "goal_audit",
];

/** Live access control: never restored over a running database (only in a full rebuild). */
export const ACCESS_TABLES: readonly string[] = [
  "auth_user",
  "auth_session",
  "auth_account",
  "auth_verification",
  "auth_rate_limit",
  "auth_failures",
  "auth_trusted_ips",
  "user_audit",
  // Per-user column choice; FK to auth_user (PLAN §3.3 lists it with the access tables).
  "view_preferences",
];

/** Single row; its data_version is raised with UPDATE after a restore, never truncated (keeps the environment label). */
export const META_TABLE = "app_meta";
