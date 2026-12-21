DROP TABLE "email_deliveries" CASCADE;--> statement-breakpoint
ALTER TABLE "users" DROP COLUMN "email_notifications";--> statement-breakpoint
DROP TYPE "public"."email_delivery_status";