-- Google sign-in (user decision 27/12, security review 27/12).
-- 1. One user per provider identity: a (provider_id, account_id) pair, e.g. a
--    Google `sub`, can only be stored once.
CREATE UNIQUE INDEX "auth_account_provider_account_unique" ON "gtm"."auth_account" USING btree ("provider_id","account_id");
--> statement-breakpoint
-- 2. Security review 27/12 (Google sign-in): a Google link into a user whose email
-- was never verified removes that user's password and sessions. Admins made by
-- `create-admin` (run on the Mac with the owner role, who typed their own
-- email) count as verified, as create-admin now writes for new ones. Only rows
-- that still carry that script's own audit trail are touched: role admin,
-- status approved, a `create_admin` row written by the script for that user
-- id with the same email. Re-running changes nothing.
UPDATE "gtm"."auth_user" AS u
SET "email_verified" = true, "updated_at" = now()
WHERE u."email_verified" = false
  AND u."role" = 'admin'
  AND u."status" = 'approved'
  AND EXISTS (
    SELECT 1 FROM "gtm"."user_audit" AS a
    WHERE a."action" = 'create_admin'
      AND a."actor_kind" = 'script'
      AND a."target_user_id" = u."id"
      AND a."target_label" = u."email"
  );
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
