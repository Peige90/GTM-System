-- Custom SQL migration (PLAN §3.3): natural keys are unique but DEFERRABLE
-- INITIALLY DEFERRED, so applyChangeSet can rename keys and merge records in one
-- transaction without ordering the statements. Drizzle cannot declare deferrable
-- constraints; they are not in src/server/db/schema.ts on purpose.
-- tests/integration/business-schema.test.ts and pnpm check:db read condeferrable.
ALTER TABLE "gtm"."accounts" ADD CONSTRAINT "accounts_account_key_key" UNIQUE ("account_key") DEFERRABLE INITIALLY DEFERRED;
--> statement-breakpoint
ALTER TABLE "gtm"."prospects" ADD CONSTRAINT "prospects_prospect_key_key" UNIQUE ("prospect_key") DEFERRABLE INITIALLY DEFERRED;
--> statement-breakpoint
-- gtm:grants v3 (appended by scripts/db/finalize-migrations.ts; do not edit by hand)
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
    IF to_regclass('gtm.user_audit') IS NOT NULL THEN
      REVOKE UPDATE, DELETE, TRUNCATE ON "gtm"."user_audit" FROM gtm_app;
    END IF;
    IF to_regclass('gtm.campaign_audit') IS NOT NULL THEN
      REVOKE UPDATE, DELETE, TRUNCATE ON "gtm"."campaign_audit" FROM gtm_app;
    END IF;
    IF to_regclass('gtm.goal_audit') IS NOT NULL THEN
      REVOKE UPDATE, DELETE, TRUNCATE ON "gtm"."goal_audit" FROM gtm_app;
    END IF;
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
