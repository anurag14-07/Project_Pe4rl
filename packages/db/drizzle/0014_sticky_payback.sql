CREATE TYPE "public"."admin_message_audience" AS ENUM('all', 'user');--> statement-breakpoint
ALTER TYPE "public"."notification_kind" ADD VALUE 'welcome';--> statement-breakpoint
ALTER TYPE "public"."notification_kind" ADD VALUE 'admin_message';--> statement-breakpoint
CREATE TABLE "admin_messages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"sent_by" uuid NOT NULL,
	"audience" "admin_message_audience" NOT NULL,
	"target_user_id" uuid,
	"body" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "admin_messages_body_check" CHECK (length(btrim("admin_messages"."body")) > 0),
	CONSTRAINT "admin_messages_target_check" CHECK (("admin_messages"."audience" = 'all' AND "admin_messages"."target_user_id" IS NULL) OR ("admin_messages"."audience" = 'user' AND "admin_messages"."target_user_id" IS NOT NULL))
);
--> statement-breakpoint
ALTER TABLE "submissions" ADD COLUMN "project_name" text;--> statement-breakpoint
ALTER TABLE "submissions" ADD COLUMN "wanted_support" text;--> statement-breakpoint
ALTER TABLE "submissions" ADD COLUMN "decision_message" text;--> statement-breakpoint
ALTER TABLE "admin_messages" ADD CONSTRAINT "admin_messages_sent_by_users_id_fk" FOREIGN KEY ("sent_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "admin_messages" ADD CONSTRAINT "admin_messages_target_user_id_users_id_fk" FOREIGN KEY ("target_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "admin_messages_created_at_idx" ON "admin_messages" USING btree ("created_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "admin_messages_target_user_idx" ON "admin_messages" USING btree ("target_user_id","created_at" DESC NULLS LAST);--> statement-breakpoint
ALTER TABLE "submissions" ADD CONSTRAINT "submissions_project_name_check" CHECK ("submissions"."project_name" IS NULL OR length(btrim("submissions"."project_name")) > 0);--> statement-breakpoint
ALTER TABLE "submissions" ADD CONSTRAINT "submissions_wanted_support_check" CHECK ("submissions"."wanted_support" IS NULL OR length(btrim("submissions"."wanted_support")) > 0);--> statement-breakpoint
ALTER TABLE "submissions" ADD CONSTRAINT "submissions_decision_message_check" CHECK ("submissions"."decision_message" IS NULL OR length(btrim("submissions"."decision_message")) > 0);
--> statement-breakpoint
-- In-app notifications are now written by the web app too (welcome, admin
-- messages, submission decisions); admin_messages is read-only for the worker.
GRANT SELECT ON TABLE "admin_messages" TO osquest_web, osquest_worker;--> statement-breakpoint
GRANT INSERT ON TABLE "admin_messages" TO osquest_web;--> statement-breakpoint
GRANT INSERT ON TABLE "user_notifications" TO osquest_web;--> statement-breakpoint
-- Wake the worker immediately when a queued submission is inserted (the
-- once-per-minute cron remains the fallback).
CREATE OR REPLACE FUNCTION notify_submission_queued() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  PERFORM pg_notify('submission_queued', NEW.id::text);
  RETURN NULL;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION notify_submission_queued() FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION notify_submission_queued() TO osquest_web, osquest_worker;--> statement-breakpoint
DROP TRIGGER IF EXISTS "submissions_notify_queued" ON "submissions";--> statement-breakpoint
CREATE TRIGGER "submissions_notify_queued"
AFTER INSERT ON "submissions"
FOR EACH ROW
WHEN (NEW.status = 'pending' AND NEW.check_state = 'queued')
EXECUTE FUNCTION notify_submission_queued();
