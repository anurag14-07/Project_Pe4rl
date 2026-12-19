ALTER TABLE "claims" ADD COLUMN "resolved_pr_url" text;--> statement-breakpoint
ALTER TABLE "claims" ADD COLUMN "resolved_pr_number" integer;--> statement-breakpoint
ALTER TABLE "claims" ADD COLUMN "status_reason" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "claims_checked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "abuse_flagged_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "abuse_flag_reason" text;--> statement-breakpoint
CREATE INDEX "claims_user_claimed_at_idx" ON "claims" USING btree ("user_id","claimed_at","id");--> statement-breakpoint
CREATE INDEX "claims_status_claimed_at_idx" ON "claims" USING btree ("status","claimed_at");--> statement-breakpoint
CREATE INDEX "claims_status_updated_at_idx" ON "claims" USING btree ("status","updated_at");--> statement-breakpoint
CREATE INDEX "users_claims_checked_at_idx" ON "users" USING btree ("claims_checked_at");--> statement-breakpoint
ALTER TABLE "claims" ADD CONSTRAINT "claims_resolved_pr_number_check" CHECK ("claims"."resolved_pr_number" IS NULL OR "claims"."resolved_pr_number" > 0);--> statement-breakpoint
ALTER TABLE "claims" ADD CONSTRAINT "claims_status_reason_check" CHECK ("claims"."status_reason" IS NULL OR length(btrim("claims"."status_reason")) > 0);--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_abuse_flag_check" CHECK (("users"."abuse_flagged_at" IS NULL) = ("users"."abuse_flag_reason" IS NULL));--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_abuse_flag_reason_check" CHECK ("users"."abuse_flag_reason" IS NULL OR length(btrim("users"."abuse_flag_reason")) > 0);