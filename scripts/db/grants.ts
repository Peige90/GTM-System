// Re-runnable privilege block appended to the END of every migration (plan M0.8).
// Each part only runs if its role exists, so the same migrations work on a
// fresh local database, in tests and in production.

/** Every version of the block starts with this; migrations keep the version they were generated with. */
export const GRANTS_MARKER_PREFIX = "-- gtm:grants v";
export const GRANTS_MARKER = "-- gtm:grants v3 (appended by scripts/db/finalize-migrations.ts; do not edit by hand)";

/** Audit trails the app may only append to (no UPDATE, DELETE, TRUNCATE for gtm_app). */
export const APPEND_ONLY_TABLES = ["user_audit", "campaign_audit", "goal_audit"] as const;

export const GRANTS_SQL = `${GRANTS_MARKER}
REVOKE ALL ON SCHEMA "gtm" FROM PUBLIC;
--> statement-breakpoint
-- Functions created later by the migration owner are not executable by PUBLIC.
-- (Per-schema default privileges cannot revoke the global PUBLIC EXECUTE default,
-- so this is set for the owner role without IN SCHEMA.)
ALTER DEFAULT PRIVILEGES REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;
--> statement-breakpoint
DO $gtm_grants$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'gtm_app') THEN
    GRANT USAGE ON SCHEMA "gtm" TO gtm_app;
    GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA "gtm" TO gtm_app;
    GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA "gtm" TO gtm_app;
    ALTER DEFAULT PRIVILEGES IN SCHEMA "gtm" GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO gtm_app;
    ALTER DEFAULT PRIVILEGES IN SCHEMA "gtm" GRANT USAGE, SELECT ON SEQUENCES TO gtm_app;
    -- Audit trails are append-only for the app: no UPDATE or DELETE.
${APPEND_ONLY_TABLES.map(
  (t) => `    IF to_regclass('gtm.${t}') IS NOT NULL THEN
      REVOKE UPDATE, DELETE, TRUNCATE ON "gtm"."${t}" FROM gtm_app;
    END IF;`,
).join("\n")}
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'gtm_backup') THEN
    GRANT USAGE ON SCHEMA "gtm" TO gtm_backup;
    GRANT SELECT ON ALL TABLES IN SCHEMA "gtm" TO gtm_backup;
    GRANT SELECT ON ALL SEQUENCES IN SCHEMA "gtm" TO gtm_backup;
    ALTER DEFAULT PRIVILEGES IN SCHEMA "gtm" GRANT SELECT ON TABLES TO gtm_backup;
    ALTER DEFAULT PRIVILEGES IN SCHEMA "gtm" GRANT SELECT ON SEQUENCES TO gtm_backup;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_namespace WHERE nspname = 'drizzle') THEN
      GRANT USAGE ON SCHEMA "drizzle" TO gtm_backup;
      GRANT SELECT ON ALL TABLES IN SCHEMA "drizzle" TO gtm_backup;
      GRANT SELECT ON ALL SEQUENCES IN SCHEMA "drizzle" TO gtm_backup;
      ALTER DEFAULT PRIVILEGES IN SCHEMA "drizzle" GRANT SELECT ON TABLES TO gtm_backup;
      ALTER DEFAULT PRIVILEGES IN SCHEMA "drizzle" GRANT SELECT ON SEQUENCES TO gtm_backup;
    END IF;
  END IF;
END
$gtm_grants$;
`;
