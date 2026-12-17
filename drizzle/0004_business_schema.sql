CREATE TABLE "gtm"."account_aliases" (
	"alias_key" text PRIMARY KEY NOT NULL,
	"account_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"reason" text
);
--> statement-breakpoint
CREATE TABLE "gtm"."account_tags" (
	"account_id" uuid NOT NULL,
	"tag_id" uuid NOT NULL,
	CONSTRAINT "account_tags_account_id_tag_id_pk" PRIMARY KEY("account_id","tag_id")
);
--> statement-breakpoint
CREATE TABLE "gtm"."accounts" (
	"id" uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid() NOT NULL,
	"account_key" text NOT NULL,
	"company" text,
	"segment" text,
	"website" text,
	"linkedin_company" text,
	"country" text,
	"region" text,
	"city" text,
	"industry" text,
	"sub_segment" text,
	"size_band" text,
	"employees_raw" text,
	"revenue_raw" text,
	"account_type" text,
	"business_line" text,
	"prior_smartdev_history" text,
	"own_status" text DEFAULT 'Target' NOT NULL,
	"status" text DEFAULT 'Target' NOT NULL,
	"outcome" text,
	"priority_tier" text,
	"fit_score" text,
	"owner_pic" text,
	"channel_lead_source" text,
	"first_touch" date,
	"own_last_touch" date,
	"last_touch" date,
	"next_action" text,
	"next_action_due" date,
	"why_now_signal" text,
	"outreach_angle" text,
	"directory_profile" text,
	"notes" text,
	"sources" text[] DEFAULT '{}'::text[] NOT NULL,
	"data_flags" text[] DEFAULT '{}'::text[] NOT NULL,
	"locked_fields" text[] DEFAULT '{}'::text[] NOT NULL,
	"seq" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "accounts_own_status" CHECK ("gtm"."accounts"."own_status" in ('Target', 'Outreach', 'Meeting', 'Qualified Lead')),
	CONSTRAINT "accounts_status" CHECK ("gtm"."accounts"."status" in ('Target', 'Outreach', 'Meeting', 'Qualified Lead')),
	CONSTRAINT "accounts_outcome" CHECK ("gtm"."accounts"."outcome" is null or "gtm"."accounts"."outcome" in ('Not started', 'Open', 'On hold', 'Lost', 'Won', 'Disqualified')),
	CONSTRAINT "accounts_account_key_nonempty" CHECK ("gtm"."accounts"."account_key" <> '')
);
--> statement-breakpoint
CREATE TABLE "gtm"."campaign_audit" (
	"id" uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid() NOT NULL,
	"tag_id" uuid NOT NULL,
	"field" text NOT NULL,
	"old_value" text,
	"new_value" text,
	"actor_user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "gtm"."campaign_tags" (
	"id" uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"start_date" date,
	"end_date" date,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "campaign_tags_name_unique" UNIQUE("name"),
	CONSTRAINT "campaign_tags_name_nonempty" CHECK (btrim("gtm"."campaign_tags"."name") <> ''),
	CONSTRAINT "campaign_tags_dates" CHECK ("gtm"."campaign_tags"."end_date" is null or ("gtm"."campaign_tags"."start_date" is not null and "gtm"."campaign_tags"."end_date" >= "gtm"."campaign_tags"."start_date"))
);
--> statement-breakpoint
CREATE TABLE "gtm"."deals" (
	"id" uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid() NOT NULL,
	"deal_id" text,
	"account_id" uuid NOT NULL,
	"deal_name" text,
	"stage_hubspot" text,
	"outcome" text,
	"amount_usd" numeric,
	"project_type" text,
	"service" text,
	"industry_hubspot" text,
	"market" text,
	"lead_source" text,
	"create_date" date,
	"close_date" date,
	"lost_reason_category" text,
	"lost_reason_detail" text,
	"owner" text,
	"contact_email" text,
	"source" text,
	"seq" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "gtm"."goal_audit" (
	"id" uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid() NOT NULL,
	"period" text NOT NULL,
	"metric" text NOT NULL,
	"field" text NOT NULL,
	"old_value" text,
	"new_value" text,
	"actor_user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "gtm"."goals" (
	"period" text NOT NULL,
	"metric" text NOT NULL,
	"target" numeric NOT NULL,
	"actual_override" numeric,
	"is_draft" boolean DEFAULT true NOT NULL,
	"updated_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "goals_period_metric_pk" PRIMARY KEY("period","metric"),
	CONSTRAINT "goals_metric" CHECK ("gtm"."goals"."metric" in ('calls', 'qualified_leads', 'revenue', 'pipeline')),
	CONSTRAINT "goals_period" CHECK ("gtm"."goals"."period" ~ '^[0-9]{4}(-(0[1-9]|1[0-2]))?$'),
	CONSTRAINT "goals_period_shape" CHECK (("gtm"."goals"."metric" = 'pipeline') = ("gtm"."goals"."period" ~ '^[0-9]{4}$')),
	CONSTRAINT "goals_target_nonnegative" CHECK ("gtm"."goals"."target" >= 0)
);
--> statement-breakpoint
CREATE TABLE "gtm"."import_batches" (
	"id" uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid() NOT NULL,
	"run_at" timestamp with time zone,
	"file_name" text,
	"llm_source" text,
	"rows_read" integer,
	"accounts_new" integer,
	"accounts_matched" integer,
	"prospects_new" integer,
	"prospects_matched" integer,
	"review_pairs" integer,
	"rows_skipped" integer,
	"note" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"status" text NOT NULL,
	"staged_rows" jsonb,
	"mapping" jsonb,
	"source_label" text,
	"tag_id" uuid,
	"preview_summary" jsonb,
	"preview_data_version" bigint,
	"skipped_rows" jsonb,
	"error_code" text,
	CONSTRAINT "import_batches_status" CHECK ("gtm"."import_batches"."status" in ('staged', 'committed', 'failed', 'expired')),
	CONSTRAINT "import_batches_no_rows_when_done" CHECK ("gtm"."import_batches"."status" not in ('committed', 'expired') or "gtm"."import_batches"."staged_rows" is null),
	CONSTRAINT "import_batches_error_code" CHECK ("gtm"."import_batches"."error_code" is null or "gtm"."import_batches"."error_code" ~ '^[A-Z][A-Z0-9_]{0,63}$')
);
--> statement-breakpoint
CREATE TABLE "gtm"."merge_reviews" (
	"id" uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid() NOT NULL,
	"kind" text NOT NULL,
	"reason" text,
	"decision" text DEFAULT 'pending' NOT NULL,
	"detected_at" timestamp with time zone DEFAULT now() NOT NULL,
	"decided_at" timestamp with time zone,
	"decided_by" uuid,
	"a_account_id" uuid,
	"b_account_id" uuid,
	"a_prospect_id" uuid,
	"b_prospect_id" uuid,
	"a_key" text NOT NULL,
	"b_key" text NOT NULL,
	"a_label" text NOT NULL,
	"b_label" text NOT NULL,
	CONSTRAINT "merge_reviews_kind" CHECK ("gtm"."merge_reviews"."kind" in ('account', 'prospect')),
	CONSTRAINT "merge_reviews_decision" CHECK ("gtm"."merge_reviews"."decision" in ('pending', 'yes', 'no', 'superseded')),
	CONSTRAINT "merge_reviews_typed_ids" CHECK (("gtm"."merge_reviews"."kind" = 'account' and "gtm"."merge_reviews"."a_prospect_id" is null and "gtm"."merge_reviews"."b_prospect_id" is null)
       or ("gtm"."merge_reviews"."kind" = 'prospect' and "gtm"."merge_reviews"."a_account_id" is null and "gtm"."merge_reviews"."b_account_id" is null))
);
--> statement-breakpoint
CREATE TABLE "gtm"."prospect_aliases" (
	"kind" text NOT NULL,
	"value" text NOT NULL,
	"prospect_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "prospect_aliases_kind_value_pk" PRIMARY KEY("kind","value"),
	CONSTRAINT "prospect_aliases_kind" CHECK ("gtm"."prospect_aliases"."kind" in ('li', 'email'))
);
--> statement-breakpoint
CREATE TABLE "gtm"."prospect_tags" (
	"prospect_id" uuid NOT NULL,
	"tag_id" uuid NOT NULL,
	CONSTRAINT "prospect_tags_prospect_id_tag_id_pk" PRIMARY KEY("prospect_id","tag_id")
);
--> statement-breakpoint
CREATE TABLE "gtm"."prospects" (
	"id" uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid() NOT NULL,
	"prospect_key" text NOT NULL,
	"account_id" uuid NOT NULL,
	"full_name" text,
	"title" text,
	"seniority" text,
	"buying_role" text,
	"email" text,
	"phone" text,
	"linkedin" text,
	"status" text DEFAULT 'Target' NOT NULL,
	"outcome" text,
	"meeting_date" date,
	"last_touch" date,
	"channel" text,
	"owner_pic" text,
	"next_action" text,
	"next_action_due" date,
	"notes" text,
	"sources" text[] DEFAULT '{}'::text[] NOT NULL,
	"data_flags" text[] DEFAULT '{}'::text[] NOT NULL,
	"locked_fields" text[] DEFAULT '{}'::text[] NOT NULL,
	"seq" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "prospects_status" CHECK ("gtm"."prospects"."status" in ('Target', 'Outreach', 'Meeting', 'Qualified Lead')),
	CONSTRAINT "prospects_outcome" CHECK ("gtm"."prospects"."outcome" is null or "gtm"."prospects"."outcome" in ('Not started', 'Open', 'On hold', 'Lost', 'Won', 'Disqualified')),
	CONSTRAINT "prospects_prospect_key_nonempty" CHECK ("gtm"."prospects"."prospect_key" <> '')
);
--> statement-breakpoint
CREATE TABLE "gtm"."research_sources" (
	"event_id" uuid NOT NULL,
	"source_label" text NOT NULL,
	"import_batch_id" uuid,
	"observed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "research_sources_event_id_source_label_pk" PRIMARY KEY("event_id","source_label")
);
--> statement-breakpoint
CREATE TABLE "gtm"."sources" (
	"id" uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid() NOT NULL,
	"kind" text NOT NULL,
	"name" text NOT NULL,
	"type" text,
	"rows_used" text,
	"trust" text,
	"link" text,
	"note" text,
	"reason" text,
	"seq" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sources_kind" CHECK ("gtm"."sources"."kind" in ('source', 'excluded'))
);
--> statement-breakpoint
CREATE TABLE "gtm"."timeline_events" (
	"id" uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid() NOT NULL,
	"account_id" uuid NOT NULL,
	"prospect_id" uuid,
	"type" text NOT NULL,
	"payload" jsonb NOT NULL,
	"source_label" text NOT NULL,
	"import_batch_id" uuid,
	"actor" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"content_hash" text,
	"superseded_by" uuid,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "timeline_events_type" CHECK ("gtm"."timeline_events"."type" in ('created', 'status_changed', 'outcome_changed', 'field_changed', 'field_conflict', 'tag_added', 'tag_removed', 'merged', 'note', 'research', 'next_action_set', 'field_unlocked')),
	CONSTRAINT "timeline_events_source_label" CHECK (btrim("gtm"."timeline_events"."source_label") <> ''),
	CONSTRAINT "timeline_events_actor" CHECK ("gtm"."timeline_events"."actor" = 'migration' or "gtm"."timeline_events"."actor" ~ '^user:[0-9a-f-]{36}$' or "gtm"."timeline_events"."actor" ~ '^ai:[a-z0-9][a-z0-9._-]{0,39}$'),
	CONSTRAINT "timeline_events_content_hash" CHECK (("gtm"."timeline_events"."content_hash" is not null) = ("gtm"."timeline_events"."type" = 'research')),
	CONSTRAINT "timeline_events_deleted" CHECK ("gtm"."timeline_events"."deleted_at" is null or "gtm"."timeline_events"."type" in ('note', 'research')),
	CONSTRAINT "timeline_events_superseded" CHECK ("gtm"."timeline_events"."superseded_by" is null or "gtm"."timeline_events"."type" = 'research')
);
--> statement-breakpoint
CREATE TABLE "gtm"."view_preferences" (
	"user_id" uuid NOT NULL,
	"mode" text NOT NULL,
	"columns" jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "view_preferences_user_id_mode_pk" PRIMARY KEY("user_id","mode"),
	CONSTRAINT "view_preferences_mode" CHECK ("gtm"."view_preferences"."mode" in ('accounts', 'prospects'))
);
--> statement-breakpoint
ALTER TABLE "gtm"."account_aliases" ADD CONSTRAINT "account_aliases_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "gtm"."accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gtm"."account_tags" ADD CONSTRAINT "account_tags_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "gtm"."accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gtm"."account_tags" ADD CONSTRAINT "account_tags_tag_id_campaign_tags_id_fk" FOREIGN KEY ("tag_id") REFERENCES "gtm"."campaign_tags"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gtm"."campaign_audit" ADD CONSTRAINT "campaign_audit_tag_id_campaign_tags_id_fk" FOREIGN KEY ("tag_id") REFERENCES "gtm"."campaign_tags"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gtm"."deals" ADD CONSTRAINT "deals_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "gtm"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gtm"."import_batches" ADD CONSTRAINT "import_batches_tag_id_campaign_tags_id_fk" FOREIGN KEY ("tag_id") REFERENCES "gtm"."campaign_tags"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gtm"."merge_reviews" ADD CONSTRAINT "merge_reviews_a_account_id_accounts_id_fk" FOREIGN KEY ("a_account_id") REFERENCES "gtm"."accounts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gtm"."merge_reviews" ADD CONSTRAINT "merge_reviews_b_account_id_accounts_id_fk" FOREIGN KEY ("b_account_id") REFERENCES "gtm"."accounts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gtm"."merge_reviews" ADD CONSTRAINT "merge_reviews_a_prospect_id_prospects_id_fk" FOREIGN KEY ("a_prospect_id") REFERENCES "gtm"."prospects"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gtm"."merge_reviews" ADD CONSTRAINT "merge_reviews_b_prospect_id_prospects_id_fk" FOREIGN KEY ("b_prospect_id") REFERENCES "gtm"."prospects"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gtm"."prospect_aliases" ADD CONSTRAINT "prospect_aliases_prospect_id_prospects_id_fk" FOREIGN KEY ("prospect_id") REFERENCES "gtm"."prospects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gtm"."prospect_tags" ADD CONSTRAINT "prospect_tags_prospect_id_prospects_id_fk" FOREIGN KEY ("prospect_id") REFERENCES "gtm"."prospects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gtm"."prospect_tags" ADD CONSTRAINT "prospect_tags_tag_id_campaign_tags_id_fk" FOREIGN KEY ("tag_id") REFERENCES "gtm"."campaign_tags"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gtm"."prospects" ADD CONSTRAINT "prospects_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "gtm"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gtm"."research_sources" ADD CONSTRAINT "research_sources_event_id_timeline_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "gtm"."timeline_events"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gtm"."research_sources" ADD CONSTRAINT "research_sources_import_batch_id_import_batches_id_fk" FOREIGN KEY ("import_batch_id") REFERENCES "gtm"."import_batches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gtm"."timeline_events" ADD CONSTRAINT "timeline_events_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "gtm"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gtm"."timeline_events" ADD CONSTRAINT "timeline_events_prospect_id_prospects_id_fk" FOREIGN KEY ("prospect_id") REFERENCES "gtm"."prospects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gtm"."timeline_events" ADD CONSTRAINT "timeline_events_import_batch_id_import_batches_id_fk" FOREIGN KEY ("import_batch_id") REFERENCES "gtm"."import_batches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gtm"."timeline_events" ADD CONSTRAINT "timeline_events_superseded_by_timeline_events_id_fk" FOREIGN KEY ("superseded_by") REFERENCES "gtm"."timeline_events"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gtm"."view_preferences" ADD CONSTRAINT "view_preferences_user_id_auth_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "gtm"."auth_user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "account_tags_tag_id_idx" ON "gtm"."account_tags" USING btree ("tag_id");--> statement-breakpoint
CREATE INDEX "accounts_country_idx" ON "gtm"."accounts" USING btree ("country");--> statement-breakpoint
CREATE INDEX "accounts_region_idx" ON "gtm"."accounts" USING btree ("region");--> statement-breakpoint
CREATE INDEX "accounts_industry_idx" ON "gtm"."accounts" USING btree ("industry");--> statement-breakpoint
CREATE INDEX "accounts_size_band_idx" ON "gtm"."accounts" USING btree ("size_band");--> statement-breakpoint
CREATE INDEX "accounts_status_idx" ON "gtm"."accounts" USING btree ("status");--> statement-breakpoint
CREATE INDEX "accounts_outcome_idx" ON "gtm"."accounts" USING btree ("outcome");--> statement-breakpoint
CREATE INDEX "accounts_business_line_idx" ON "gtm"."accounts" USING btree ("business_line");--> statement-breakpoint
CREATE INDEX "accounts_last_touch_idx" ON "gtm"."accounts" USING btree ("last_touch");--> statement-breakpoint
CREATE INDEX "accounts_next_action_due_idx" ON "gtm"."accounts" USING btree ("next_action_due");--> statement-breakpoint
CREATE INDEX "campaign_audit_tag_id_idx" ON "gtm"."campaign_audit" USING btree ("tag_id");--> statement-breakpoint
CREATE UNIQUE INDEX "deals_deal_id_unique" ON "gtm"."deals" USING btree ("deal_id") WHERE "gtm"."deals"."deal_id" is not null;--> statement-breakpoint
CREATE INDEX "deals_account_id_idx" ON "gtm"."deals" USING btree ("account_id");--> statement-breakpoint
CREATE INDEX "goal_audit_period_metric_idx" ON "gtm"."goal_audit" USING btree ("period","metric");--> statement-breakpoint
CREATE INDEX "import_batches_status_created_idx" ON "gtm"."import_batches" USING btree ("status","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "merge_reviews_open_pair_unique" ON "gtm"."merge_reviews" USING btree ("kind",least(coalesce(a_account_id, a_prospect_id), coalesce(b_account_id, b_prospect_id)),greatest(coalesce(a_account_id, a_prospect_id), coalesce(b_account_id, b_prospect_id))) WHERE decision in ('pending', 'no') and coalesce(a_account_id, a_prospect_id) is not null and coalesce(b_account_id, b_prospect_id) is not null;--> statement-breakpoint
CREATE INDEX "merge_reviews_decision_idx" ON "gtm"."merge_reviews" USING btree ("decision");--> statement-breakpoint
CREATE INDEX "prospect_tags_tag_id_idx" ON "gtm"."prospect_tags" USING btree ("tag_id");--> statement-breakpoint
CREATE INDEX "prospects_account_id_idx" ON "gtm"."prospects" USING btree ("account_id");--> statement-breakpoint
CREATE INDEX "prospects_status_idx" ON "gtm"."prospects" USING btree ("status");--> statement-breakpoint
CREATE INDEX "prospects_outcome_idx" ON "gtm"."prospects" USING btree ("outcome");--> statement-breakpoint
CREATE INDEX "prospects_last_touch_idx" ON "gtm"."prospects" USING btree ("last_touch");--> statement-breakpoint
CREATE INDEX "prospects_next_action_due_idx" ON "gtm"."prospects" USING btree ("next_action_due");--> statement-breakpoint
CREATE INDEX "research_sources_observed_at_idx" ON "gtm"."research_sources" USING btree ("observed_at");--> statement-breakpoint
CREATE INDEX "timeline_events_account_created_idx" ON "gtm"."timeline_events" USING btree ("account_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "timeline_events_research_hash_idx" ON "gtm"."timeline_events" USING btree ("account_id","prospect_id","content_hash");--> statement-breakpoint
CREATE INDEX "timeline_events_type_created_idx" ON "gtm"."timeline_events" USING btree ("type","created_at");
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
