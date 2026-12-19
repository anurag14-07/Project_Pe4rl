CREATE TYPE "public"."email_delivery_status" AS ENUM('pending', 'sent', 'failed');--> statement-breakpoint
CREATE TYPE "public"."submission_check_state" AS ENUM('queued', 'checking', 'checked', 'failed');--> statement-breakpoint
CREATE TABLE "email_deliveries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"key" text NOT NULL,
	"kind" text NOT NULL,
	"submission_id" uuid,
	"recipient" text NOT NULL,
	"subject" text NOT NULL,
	"html" text NOT NULL,
	"text" text NOT NULL,
	"status" "email_delivery_status" DEFAULT 'pending' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone DEFAULT now() NOT NULL,
	"provider_id" text,
	"last_error" text,
	"sent_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "email_deliveries_key_check" CHECK (length(btrim("email_deliveries"."key")) > 0),
	CONSTRAINT "email_deliveries_recipient_check" CHECK (length(btrim("email_deliveries"."recipient")) > 0),
	CONSTRAINT "email_deliveries_attempts_check" CHECK ("email_deliveries"."attempts" >= 0),
	CONSTRAINT "email_deliveries_sent_at_check" CHECK (("email_deliveries"."status" = 'sent' AND "email_deliveries"."sent_at" IS NOT NULL) OR ("email_deliveries"."status" <> 'sent' AND "email_deliveries"."sent_at" IS NULL))
);
--> statement-breakpoint
ALTER TABLE "submissions" ADD COLUMN "submitter_declared_maintainer" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "submissions" ADD COLUMN "check_state" "submission_check_state" DEFAULT 'queued' NOT NULL;--> statement-breakpoint
ALTER TABLE "submissions" ADD COLUMN "facts" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "submissions" ADD COLUMN "gates" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "submissions" ADD COLUMN "checked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "submissions" ADD COLUMN "check_error" text;--> statement-breakpoint
ALTER TABLE "submissions" ADD COLUMN "curated_summary" text;--> statement-breakpoint
ALTER TABLE "submissions" ADD COLUMN "difficulty_hint" "issue_difficulty";--> statement-breakpoint
ALTER TABLE "submissions" ADD COLUMN "difficulty_hint_issue_count" integer;--> statement-breakpoint
ALTER TABLE "email_deliveries" ADD CONSTRAINT "email_deliveries_submission_id_submissions_id_fk" FOREIGN KEY ("submission_id") REFERENCES "public"."submissions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "email_deliveries_key_key" ON "email_deliveries" USING btree ("key");--> statement-breakpoint
CREATE INDEX "email_deliveries_pending_retry_idx" ON "email_deliveries" USING btree ("next_attempt_at","created_at") WHERE "email_deliveries"."status" IN ('pending', 'failed');--> statement-breakpoint
CREATE INDEX "email_deliveries_submission_id_idx" ON "email_deliveries" USING btree ("submission_id");--> statement-breakpoint
CREATE INDEX "submissions_submitted_by_created_at_idx" ON "submissions" USING btree ("submitted_by","created_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "submissions_check_queued_idx" ON "submissions" USING btree ("created_at","id") WHERE "submissions"."check_state" = 'queued';--> statement-breakpoint
ALTER TABLE "submissions" ADD CONSTRAINT "submissions_facts_object_check" CHECK (jsonb_typeof("submissions"."facts") = 'object');--> statement-breakpoint
ALTER TABLE "submissions" ADD CONSTRAINT "submissions_gates_array_check" CHECK (jsonb_typeof("submissions"."gates") = 'array');--> statement-breakpoint
ALTER TABLE "submissions" ADD CONSTRAINT "submissions_difficulty_hint_count_check" CHECK ("submissions"."difficulty_hint_issue_count" IS NULL OR "submissions"."difficulty_hint_issue_count" > 0);--> statement-breakpoint
CREATE TRIGGER email_deliveries_set_updated_at BEFORE UPDATE ON "email_deliveries" FOR EACH ROW EXECUTE FUNCTION set_updated_at();