CREATE TYPE "public"."discovery_request_status" AS ENUM('queued', 'running', 'completed', 'failed');--> statement-breakpoint
CREATE TABLE "repo_discovery_request_items" (
	"request_id" uuid NOT NULL,
	"repo_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "repo_discovery_request_items_pkey" PRIMARY KEY("request_id","repo_id"),
	CONSTRAINT "repo_discovery_request_items_position_check" CHECK ("repo_discovery_request_items"."position" >= 1)
);
--> statement-breakpoint
CREATE TABLE "repo_discovery_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"requested_by" uuid NOT NULL,
	"status" "discovery_request_status" DEFAULT 'queued' NOT NULL,
	"requested_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"result_limit" integer DEFAULT 50 NOT NULL,
	"stats" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"error_message" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "repo_discovery_requests_result_limit_check" CHECK ("repo_discovery_requests"."result_limit" >= 1 AND "repo_discovery_requests"."result_limit" <= 50),
	CONSTRAINT "repo_discovery_requests_stats_check" CHECK (jsonb_typeof("repo_discovery_requests"."stats") = 'object'),
	CONSTRAINT "repo_discovery_requests_error_message_check" CHECK ("repo_discovery_requests"."error_message" IS NULL OR length(btrim("repo_discovery_requests"."error_message")) > 0),
	CONSTRAINT "repo_discovery_requests_status_state_check" CHECK ((
        ("repo_discovery_requests"."status" = 'queued' AND "repo_discovery_requests"."started_at" IS NULL AND "repo_discovery_requests"."finished_at" IS NULL AND "repo_discovery_requests"."error_message" IS NULL) OR
        ("repo_discovery_requests"."status" = 'running' AND "repo_discovery_requests"."started_at" IS NOT NULL AND "repo_discovery_requests"."finished_at" IS NULL AND "repo_discovery_requests"."error_message" IS NULL) OR
        ("repo_discovery_requests"."status" = 'completed' AND "repo_discovery_requests"."started_at" IS NOT NULL AND "repo_discovery_requests"."finished_at" IS NOT NULL AND "repo_discovery_requests"."error_message" IS NULL) OR
        ("repo_discovery_requests"."status" = 'failed' AND "repo_discovery_requests"."started_at" IS NOT NULL AND "repo_discovery_requests"."finished_at" IS NOT NULL AND "repo_discovery_requests"."error_message" IS NOT NULL)
      ))
);
--> statement-breakpoint
ALTER TABLE "repo_discovery_request_items" ADD CONSTRAINT "repo_discovery_request_items_request_id_repo_discovery_requests_id_fk" FOREIGN KEY ("request_id") REFERENCES "public"."repo_discovery_requests"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repo_discovery_request_items" ADD CONSTRAINT "repo_discovery_request_items_repo_id_repos_id_fk" FOREIGN KEY ("repo_id") REFERENCES "public"."repos"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repo_discovery_requests" ADD CONSTRAINT "repo_discovery_requests_requested_by_users_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "repo_discovery_request_items_position_key" ON "repo_discovery_request_items" USING btree ("request_id","position");--> statement-breakpoint
CREATE UNIQUE INDEX "repo_discovery_requests_single_active_idx" ON "repo_discovery_requests" USING btree ((("status" IN ('queued', 'running')))) WHERE "repo_discovery_requests"."status" IN ('queued', 'running');--> statement-breakpoint
CREATE INDEX "repo_discovery_requests_queued_idx" ON "repo_discovery_requests" USING btree ("requested_at","id") WHERE "repo_discovery_requests"."status" = 'queued';--> statement-breakpoint
CREATE INDEX "repo_discovery_requests_latest_idx" ON "repo_discovery_requests" USING btree ("created_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE TRIGGER "repo_discovery_requests_set_updated_at" BEFORE UPDATE ON "repo_discovery_requests" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
-- Explicit grants for the discovery request workflow: web queues requests and
-- polls results; worker claims/updates requests and inserts immutable items.
GRANT SELECT, INSERT ON TABLE "repo_discovery_requests" TO osquest_web;--> statement-breakpoint
GRANT SELECT ON TABLE "repo_discovery_request_items" TO osquest_web;--> statement-breakpoint
GRANT SELECT, UPDATE ON TABLE "repo_discovery_requests" TO osquest_worker;--> statement-breakpoint
GRANT SELECT, INSERT ON TABLE "repo_discovery_request_items" TO osquest_worker;