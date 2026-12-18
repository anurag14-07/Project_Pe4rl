CREATE TABLE "ai_daily_usage" (
	"day" date PRIMARY KEY NOT NULL,
	"calls" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ai_daily_usage_calls_check" CHECK ("ai_daily_usage"."calls" >= 0)
);
--> statement-breakpoint
CREATE TRIGGER ai_daily_usage_set_updated_at BEFORE UPDATE ON "ai_daily_usage" FOR EACH ROW EXECUTE FUNCTION set_updated_at();
--> statement-breakpoint
ALTER TABLE "claims" DROP CONSTRAINT "claims_rating_at_claim_check";--> statement-breakpoint
ALTER TABLE "claims" ALTER COLUMN "difficulty_at_claim" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "issues" DROP CONSTRAINT "issues_rating_range_check";--> statement-breakpoint
-- Convert legacy manual difficulty into the rating source before dropping old columns.
UPDATE "issues"
SET "rating_source" = 'manual'::"issue_rating_source"
WHERE "difficulty_source" = 'manual' AND "rating_source" <> 'manual';--> statement-breakpoint
-- Clamp legacy issue ratings into the new 500..2500 scale and recompute points.
UPDATE "issues"
SET
  "rating" = LEAST(2500, GREATEST(500, "rating")),
  "points" = LEAST(2500, GREATEST(500, "rating")) / 10;--> statement-breakpoint
DROP INDEX "issues_state_difficulty_idx";--> statement-breakpoint
ALTER TABLE "issues" DROP COLUMN "difficulty";--> statement-breakpoint
ALTER TABLE "issues" DROP COLUMN "difficulty_source";--> statement-breakpoint
DROP TYPE "public"."difficulty_source";--> statement-breakpoint
ALTER TABLE "issues" ADD COLUMN "rating_model" text;--> statement-breakpoint
ALTER TABLE "issues" ADD COLUMN "rating_prompt_version" text;--> statement-breakpoint
ALTER TABLE "issues" ADD COLUMN "rating_input_hash" text;--> statement-breakpoint
CREATE INDEX "issues_state_rating_id_idx" ON "issues" USING btree ("state","rating","id");--> statement-breakpoint
ALTER TABLE "claims" ADD CONSTRAINT "claims_rating_at_claim_check" CHECK (("claims"."rating_at_claim" >= 100 AND "claims"."rating_at_claim" <= 3000 AND "claims"."rating_at_claim" % 100 = 0) OR ("claims"."rating_at_claim" >= 500 AND "claims"."rating_at_claim" <= 2500 AND "claims"."rating_at_claim" % 10 = 0));--> statement-breakpoint
ALTER TABLE "issues" ADD CONSTRAINT "issues_rating_ai_metadata_check" CHECK (("issues"."rating_model" IS NULL AND "issues"."rating_prompt_version" IS NULL AND "issues"."rating_input_hash" IS NULL) OR ("issues"."rating_model" IS NOT NULL AND "issues"."rating_prompt_version" IS NOT NULL AND "issues"."rating_input_hash" IS NOT NULL AND length("issues"."rating_input_hash") > 0));--> statement-breakpoint
ALTER TABLE "issues" ADD CONSTRAINT "issues_rating_range_check" CHECK ("issues"."rating" >= 500 AND "issues"."rating" <= 2500 AND "issues"."rating" % 10 = 0);
