CREATE TYPE "public"."issue_rating_state" AS ENUM('pending', 'rated', 'rating_failed', 'manual_review');--> statement-breakpoint
CREATE TYPE "public"."quality_gate_status" AS ENUM('pass', 'fail', 'unknown');--> statement-breakpoint
CREATE TYPE "public"."repo_review_state" AS ENUM('pending', 'approved', 'dismissed');--> statement-breakpoint
CREATE TABLE "repo_ingestion_queue" (
	"repo_id" uuid PRIMARY KEY NOT NULL,
	"reason" text NOT NULL,
	"requested_by" uuid,
	"requested_at" timestamp with time zone DEFAULT now() NOT NULL,
	"processed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "repo_ingestion_queue_reason_check" CHECK (length(btrim("repo_ingestion_queue"."reason")) > 0)
);
--> statement-breakpoint
-- repo_ingestion_queue is mutable: maintain updated_at with the shared trigger.
CREATE TRIGGER repo_ingestion_queue_set_updated_at BEFORE UPDATE ON "repo_ingestion_queue" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
ALTER TABLE "issues" ADD COLUMN "rating_state" "issue_rating_state" DEFAULT 'rated' NOT NULL;--> statement-breakpoint
ALTER TABLE "repos" ADD COLUMN "review_state" "repo_review_state" DEFAULT 'pending' NOT NULL;--> statement-breakpoint
ALTER TABLE "repos" ADD COLUMN "approved_by" uuid;--> statement-breakpoint
ALTER TABLE "repos" ADD COLUMN "approved_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "repos" ADD COLUMN "reviewed_by" uuid;--> statement-breakpoint
ALTER TABLE "repos" ADD COLUMN "reviewed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "repos" ADD COLUMN "review_reason" text;--> statement-breakpoint
ALTER TABLE "repos" ADD COLUMN "review_deferred_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "repos" ADD COLUMN "discovery_evidence" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "repos" ADD COLUMN "quality_gate_status" "quality_gate_status" DEFAULT 'unknown' NOT NULL;--> statement-breakpoint
-- Backfill before the review/approval checks are added: previously listed and
-- removed repos were already approved for publication; hidden discovery rows
-- become pending candidates awaiting admin review.
UPDATE "repos"
SET "review_state" = 'approved',
    "approved_at" = COALESCE("listed_at", "created_at", now())
WHERE "status" IN ('listed', 'removed');--> statement-breakpoint
ALTER TABLE "repo_ingestion_queue" ADD CONSTRAINT "repo_ingestion_queue_repo_id_repos_id_fk" FOREIGN KEY ("repo_id") REFERENCES "public"."repos"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repo_ingestion_queue" ADD CONSTRAINT "repo_ingestion_queue_requested_by_users_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "repo_ingestion_queue_pending_idx" ON "repo_ingestion_queue" USING btree ("requested_at","repo_id") WHERE "repo_ingestion_queue"."processed_at" IS NULL;--> statement-breakpoint
ALTER TABLE "repos" ADD CONSTRAINT "repos_approved_by_users_id_fk" FOREIGN KEY ("approved_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repos" ADD CONSTRAINT "repos_reviewed_by_users_id_fk" FOREIGN KEY ("reviewed_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "issues_rating_state_idx" ON "issues" USING btree ("rating_state","repo_id");--> statement-breakpoint
CREATE INDEX "repos_review_status_trending_idx" ON "repos" USING btree ("review_state","status","trending_score" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "repos_review_state_pushed_idx" ON "repos" USING btree ("review_state","pushed_at" DESC NULLS LAST,"full_name");--> statement-breakpoint
ALTER TABLE "repos" ADD CONSTRAINT "repos_listed_review_state_check" CHECK ("repos"."status" <> 'listed' OR "repos"."review_state" = 'approved');--> statement-breakpoint
ALTER TABLE "repos" ADD CONSTRAINT "repos_approval_metadata_check" CHECK (("repos"."review_state" = 'approved' AND "repos"."approved_at" IS NOT NULL) OR ("repos"."review_state" <> 'approved' AND "repos"."approved_at" IS NULL AND "repos"."approved_by" IS NULL));--> statement-breakpoint
ALTER TABLE "repos" ADD CONSTRAINT "repos_review_metadata_check" CHECK ("repos"."reviewed_by" IS NULL OR "repos"."reviewed_at" IS NOT NULL);--> statement-breakpoint
ALTER TABLE "repos" ADD CONSTRAINT "repos_review_reason_check" CHECK ("repos"."review_reason" IS NULL OR length(btrim("repos"."review_reason")) > 0);--> statement-breakpoint
ALTER TABLE "repos" ADD CONSTRAINT "repos_dismissed_reason_check" CHECK ("repos"."review_state" <> 'dismissed' OR ("repos"."review_reason" IS NOT NULL AND length(btrim("repos"."review_reason")) > 0));--> statement-breakpoint
ALTER TABLE "repos" ADD CONSTRAINT "repos_discovery_evidence_check" CHECK (jsonb_typeof("repos"."discovery_evidence") = 'object');