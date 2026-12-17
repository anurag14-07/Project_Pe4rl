CREATE TYPE "public"."issue_rating_source" AS ENUM('heuristic', 'label', 'manual', 'ai', 'calibrated');--> statement-breakpoint
ALTER TABLE "issues" ADD COLUMN "rating" integer;--> statement-breakpoint
ALTER TABLE "issues" ADD COLUMN "rating_source" "issue_rating_source" DEFAULT 'heuristic' NOT NULL;--> statement-breakpoint
ALTER TABLE "issues" ADD COLUMN "rating_reasons" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
UPDATE "issues"
SET
  "rating" = CASE "difficulty"
    WHEN 'easy' THEN 600
    WHEN 'medium' THEN 1200
    WHEN 'hard' THEN 2000
  END,
  "rating_source" = CASE "difficulty_source"
    WHEN 'manual' THEN 'manual'::"issue_rating_source"
    WHEN 'label' THEN 'label'::"issue_rating_source"
    ELSE 'heuristic'::"issue_rating_source"
  END,
  "rating_reasons" = jsonb_build_array(
    'Backfilled legacy ' || "difficulty"::text || ' difficulty to rating ' ||
      CASE "difficulty"
        WHEN 'easy' THEN 600
        WHEN 'medium' THEN 1200
        WHEN 'hard' THEN 2000
      END::text || '.'
  ),
  "points" = (
    CASE "difficulty"
      WHEN 'easy' THEN 600
      WHEN 'medium' THEN 1200
      WHEN 'hard' THEN 2000
    END
  ) / 10;--> statement-breakpoint
ALTER TABLE "issues" ALTER COLUMN "rating" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "claims" ADD COLUMN "rating_at_claim" integer;--> statement-breakpoint
UPDATE "claims"
SET "rating_at_claim" = CASE "difficulty_at_claim"
  WHEN 'easy' THEN 600
  WHEN 'medium' THEN 1200
  WHEN 'hard' THEN 2000
END;--> statement-breakpoint
ALTER TABLE "claims" ALTER COLUMN "rating_at_claim" SET NOT NULL;--> statement-breakpoint
CREATE INDEX "issues_state_rating_idx" ON "issues" USING btree ("state","rating");--> statement-breakpoint
ALTER TABLE "claims" ADD CONSTRAINT "claims_rating_at_claim_check" CHECK ("claims"."rating_at_claim" >= 100 AND "claims"."rating_at_claim" <= 3000 AND "claims"."rating_at_claim" % 100 = 0);--> statement-breakpoint
ALTER TABLE "issues" ADD CONSTRAINT "issues_rating_range_check" CHECK ("issues"."rating" >= 100 AND "issues"."rating" <= 3000 AND "issues"."rating" % 100 = 0);--> statement-breakpoint
ALTER TABLE "issues" ADD CONSTRAINT "issues_points_rating_check" CHECK ("issues"."points" = "issues"."rating" / 10);--> statement-breakpoint
ALTER TABLE "issues" ADD CONSTRAINT "issues_rating_reasons_array_check" CHECK (jsonb_typeof("issues"."rating_reasons") = 'array');--> statement-breakpoint
