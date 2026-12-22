CREATE TABLE "analytics_page_views" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"path" text NOT NULL,
	"visitor_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "analytics_page_views_path_check" CHECK (length("analytics_page_views"."path") > 0 AND left("analytics_page_views"."path", 1) = '/'),
	CONSTRAINT "analytics_page_views_visitor_hash_check" CHECK ("analytics_page_views"."visitor_hash" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
CREATE INDEX "analytics_page_views_created_at_idx" ON "analytics_page_views" USING btree ("created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "analytics_page_views_visitor_created_idx" ON "analytics_page_views" USING btree ("visitor_hash","created_at");--> statement-breakpoint
-- First-party analytics is written and read by the web app only (no update/delete).
GRANT SELECT, INSERT ON TABLE "analytics_page_views" TO osquest_web;