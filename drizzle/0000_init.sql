CREATE SCHEMA "gtm";
--> statement-breakpoint
CREATE TABLE "gtm"."app_meta" (
	"id" integer PRIMARY KEY DEFAULT 1 NOT NULL,
	"data_version" bigint DEFAULT 0 NOT NULL,
	"environment" text,
	CONSTRAINT "app_meta_singleton" CHECK ("gtm"."app_meta"."id" = 1),
	CONSTRAINT "app_meta_environment" CHECK ("gtm"."app_meta"."environment" in ('production', 'local', 'test'))
);
--> statement-breakpoint
CREATE TABLE "gtm"."auth_failures" (
	"email_hash" text PRIMARY KEY NOT NULL,
	"count" integer DEFAULT 0 NOT NULL,
	"first_at" timestamp with time zone DEFAULT now() NOT NULL,
	"locked_until" timestamp with time zone,
	"lock_level" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "gtm"."auth_account" (
	"id" uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid() NOT NULL,
	"account_id" text NOT NULL,
	"provider_id" text NOT NULL,
	"user_id" uuid NOT NULL,
	"access_token" text,
	"refresh_token" text,
	"id_token" text,
	"access_token_expires_at" timestamp with time zone,
	"refresh_token_expires_at" timestamp with time zone,
	"scope" text,
	"password" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "gtm"."auth_rate_limit" (
	"id" uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid() NOT NULL,
	"key" text NOT NULL,
	"count" integer NOT NULL,
	"last_request" bigint NOT NULL,
	CONSTRAINT "auth_rate_limit_key_unique" UNIQUE("key")
);
--> statement-breakpoint
CREATE TABLE "gtm"."auth_session" (
	"id" uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"token" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"ip_address" text,
	"user_agent" text,
	"user_id" uuid NOT NULL,
	"impersonated_by" text,
	CONSTRAINT "auth_session_token_unique" UNIQUE("token")
);
--> statement-breakpoint
CREATE TABLE "gtm"."auth_user" (
	"id" uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"email" text NOT NULL,
	"email_verified" boolean DEFAULT false NOT NULL,
	"image" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"role" text DEFAULT 'viewer' NOT NULL,
	"banned" boolean DEFAULT true NOT NULL,
	"ban_reason" text,
	"ban_expires" timestamp with time zone,
	"status" text DEFAULT 'pending' NOT NULL,
	"must_change_password" boolean DEFAULT false NOT NULL,
	"temp_password_expires_at" timestamp with time zone,
	CONSTRAINT "auth_user_email_unique" UNIQUE("email"),
	CONSTRAINT "auth_user_status" CHECK ("gtm"."auth_user"."status" in ('pending', 'approved', 'disabled')),
	CONSTRAINT "auth_user_role" CHECK ("gtm"."auth_user"."role" in ('admin', 'viewer')),
	CONSTRAINT "auth_user_status_ban" CHECK (("gtm"."auth_user"."status" <> 'approved') = "gtm"."auth_user"."banned"),
	CONSTRAINT "auth_user_no_ban_expiry" CHECK ("gtm"."auth_user"."ban_expires" is null)
);
--> statement-breakpoint
CREATE TABLE "gtm"."auth_verification" (
	"id" uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid() NOT NULL,
	"identifier" text NOT NULL,
	"value" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "gtm"."user_audit" (
	"id" uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid() NOT NULL,
	"actor_kind" text NOT NULL,
	"actor_user_id" uuid,
	"action" text NOT NULL,
	"target_user_id" uuid,
	"target_label" text,
	"detail" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_audit_actor_kind" CHECK ("gtm"."user_audit"."actor_kind" in ('user', 'system', 'script')),
	CONSTRAINT "user_audit_actor_user" CHECK (("gtm"."user_audit"."actor_kind" = 'user') = ("gtm"."user_audit"."actor_user_id" is not null))
);
--> statement-breakpoint
ALTER TABLE "gtm"."auth_account" ADD CONSTRAINT "auth_account_user_id_auth_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "gtm"."auth_user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gtm"."auth_session" ADD CONSTRAINT "auth_session_user_id_auth_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "gtm"."auth_user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "auth_account_userId_idx" ON "gtm"."auth_account" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "auth_session_userId_idx" ON "gtm"."auth_session" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "auth_verification_identifier_idx" ON "gtm"."auth_verification" USING btree ("identifier");--> statement-breakpoint
CREATE INDEX "user_audit_created_at_idx" ON "gtm"."user_audit" USING btree ("created_at");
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
