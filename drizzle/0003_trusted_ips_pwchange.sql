CREATE TABLE "gtm"."auth_trusted_ips" (
	"email_hash" text NOT NULL,
	"ip_hash" text NOT NULL,
	"last_success_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "auth_trusted_ips_email_hash_ip_hash_pk" PRIMARY KEY("email_hash","ip_hash")
);
--> statement-breakpoint
ALTER TABLE "gtm"."auth_failures" DROP CONSTRAINT "auth_failures_scope";--> statement-breakpoint
ALTER TABLE "gtm"."auth_failures" ADD CONSTRAINT "auth_failures_scope" CHECK ("gtm"."auth_failures"."scope" = 'global' or "gtm"."auth_failures"."scope" = 'pwchange' or "gtm"."auth_failures"."scope" like 'ip:%');
--> statement-breakpoint
-- gtm:grants v2 (appended by scripts/db/finalize-migrations.ts; do not edit by hand)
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
    -- The audit trail is append-only for the app: no UPDATE or DELETE.
    IF to_regclass('gtm.user_audit') IS NOT NULL THEN
      REVOKE UPDATE, DELETE, TRUNCATE ON "gtm"."user_audit" FROM gtm_app;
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
