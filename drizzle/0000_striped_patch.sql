CREATE TABLE "audit_logs" (
	"id" serial PRIMARY KEY NOT NULL,
	"actor_user_id" integer,
	"actor_label" text NOT NULL,
	"action" text NOT NULL,
	"entity_type" text NOT NULL,
	"entity_id" integer,
	"details" jsonb,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "documents" (
	"id" serial PRIMARY KEY NOT NULL,
	"original_filename" text NOT NULL,
	"stored_filename" text NOT NULL,
	"processed_filename" text,
	"mime_type" text NOT NULL,
	"file_size_bytes" integer NOT NULL,
	"document_type" text NOT NULL,
	"language_hint" text DEFAULT 'eng+hin' NOT NULL,
	"uploaded_by_user_id" integer,
	"processing_status" text DEFAULT 'queued' NOT NULL,
	"current_stage" text DEFAULT 'upload' NOT NULL,
	"preprocessing_meta" jsonb,
	"pipeline_stages" jsonb,
	"error_message" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "extracted_fields" (
	"id" serial PRIMARY KEY NOT NULL,
	"land_record_id" integer NOT NULL,
	"field_name" text NOT NULL,
	"extracted_value" text,
	"corrected_value" text,
	"status" text DEFAULT 'not_found' NOT NULL,
	"confidence" double precision DEFAULT 0 NOT NULL,
	"source_snippet" text,
	"extraction_method" text DEFAULT 'rule_pattern' NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "land_records" (
	"id" serial PRIMARY KEY NOT NULL,
	"document_id" integer NOT NULL,
	"owner_name" text,
	"survey_number" text,
	"khasra_number" text,
	"khata_number" text,
	"area" double precision,
	"area_raw" text,
	"area_unit" text,
	"village" text,
	"tehsil" text,
	"district" text,
	"land_type" text,
	"ownership_details" text,
	"mutation_number" text,
	"registration_number" text,
	"overall_confidence" double precision DEFAULT 0 NOT NULL,
	"confidence_tier" text DEFAULT 'low' NOT NULL,
	"validation_status" text DEFAULT 'failed' NOT NULL,
	"verification_status" text DEFAULT 'pending_verification' NOT NULL,
	"has_duplicate_risk" boolean DEFAULT false NOT NULL,
	"verified_by_user_id" integer,
	"verified_at" timestamp,
	"review_notes" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "land_records_document_id_unique" UNIQUE("document_id")
);
--> statement-breakpoint
CREATE TABLE "ocr_results" (
	"id" serial PRIMARY KEY NOT NULL,
	"document_id" integer NOT NULL,
	"engine" text NOT NULL,
	"language_used" text NOT NULL,
	"raw_text" text DEFAULT '' NOT NULL,
	"mean_confidence" double precision DEFAULT 0 NOT NULL,
	"word_count" integer DEFAULT 0 NOT NULL,
	"line_count" integer DEFAULT 0 NOT NULL,
	"word_confidences" jsonb,
	"processing_status" text NOT NULL,
	"processing_time_ms" integer DEFAULT 0 NOT NULL,
	"error_info" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "ocr_results_document_id_unique" UNIQUE("document_id")
);
--> statement-breakpoint
CREATE TABLE "system_settings" (
	"id" serial PRIMARY KEY NOT NULL,
	"key" text NOT NULL,
	"value" jsonb NOT NULL,
	"updated_by_user_id" integer,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "system_settings_key_unique" UNIQUE("key")
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" serial PRIMARY KEY NOT NULL,
	"uid" text NOT NULL,
	"email" text NOT NULL,
	"full_name" text NOT NULL,
	"role" text DEFAULT 'officer' NOT NULL,
	"department" text DEFAULT 'Revenue & Land Records' NOT NULL,
	"password_hash" text,
	"auth_provider" text DEFAULT 'local' NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "users_uid_unique" UNIQUE("uid"),
	CONSTRAINT "users_email_unique" UNIQUE("email")
);
--> statement-breakpoint
CREATE TABLE "validation_results" (
	"id" serial PRIMARY KEY NOT NULL,
	"land_record_id" integer NOT NULL,
	"field_name" text NOT NULL,
	"rule_code" text NOT NULL,
	"severity" text NOT NULL,
	"description" text NOT NULL,
	"suggested_correction" text,
	"duplicate_record_id" integer,
	"duplicate_type" text,
	"resolved" boolean DEFAULT false NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "verification_history" (
	"id" serial PRIMARY KEY NOT NULL,
	"land_record_id" integer NOT NULL,
	"actor_user_id" integer,
	"actor_name" text NOT NULL,
	"action" text NOT NULL,
	"previous_status" text,
	"new_status" text,
	"changes" jsonb,
	"notes" text,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_uploaded_by_user_id_users_id_fk" FOREIGN KEY ("uploaded_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "extracted_fields" ADD CONSTRAINT "extracted_fields_land_record_id_land_records_id_fk" FOREIGN KEY ("land_record_id") REFERENCES "public"."land_records"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "land_records" ADD CONSTRAINT "land_records_document_id_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."documents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "land_records" ADD CONSTRAINT "land_records_verified_by_user_id_users_id_fk" FOREIGN KEY ("verified_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ocr_results" ADD CONSTRAINT "ocr_results_document_id_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."documents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "system_settings" ADD CONSTRAINT "system_settings_updated_by_user_id_users_id_fk" FOREIGN KEY ("updated_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "validation_results" ADD CONSTRAINT "validation_results_land_record_id_land_records_id_fk" FOREIGN KEY ("land_record_id") REFERENCES "public"."land_records"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "verification_history" ADD CONSTRAINT "verification_history_land_record_id_land_records_id_fk" FOREIGN KEY ("land_record_id") REFERENCES "public"."land_records"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "verification_history" ADD CONSTRAINT "verification_history_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_audit_logs_created" ON "audit_logs" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "idx_audit_logs_entity" ON "audit_logs" USING btree ("entity_type","entity_id");--> statement-breakpoint
CREATE INDEX "idx_documents_status" ON "documents" USING btree ("processing_status");--> statement-breakpoint
CREATE INDEX "idx_documents_created_at" ON "documents" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "idx_extracted_fields_record" ON "extracted_fields" USING btree ("land_record_id");--> statement-breakpoint
CREATE INDEX "idx_land_records_survey" ON "land_records" USING btree ("survey_number");--> statement-breakpoint
CREATE INDEX "idx_land_records_village" ON "land_records" USING btree ("village");--> statement-breakpoint
CREATE INDEX "idx_land_records_district" ON "land_records" USING btree ("district");--> statement-breakpoint
CREATE INDEX "idx_land_records_verification" ON "land_records" USING btree ("verification_status");--> statement-breakpoint
CREATE INDEX "idx_land_records_validation" ON "land_records" USING btree ("validation_status");--> statement-breakpoint
CREATE INDEX "idx_validation_results_record" ON "validation_results" USING btree ("land_record_id");--> statement-breakpoint
CREATE INDEX "idx_verification_history_record" ON "verification_history" USING btree ("land_record_id");