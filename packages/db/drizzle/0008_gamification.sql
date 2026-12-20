CREATE TYPE "public"."decoration_kind" AS ENUM('frame', 'badge', 'name_effect');--> statement-breakpoint
CREATE TYPE "public"."notification_kind" AS ENUM('points_awarded', 'decoration_unlocked');--> statement-breakpoint
CREATE TABLE "user_equipped_badges" (
	"user_id" uuid NOT NULL,
	"slot" smallint NOT NULL,
	"decoration_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_equipped_badges_pkey" PRIMARY KEY("user_id","slot"),
	CONSTRAINT "user_equipped_badges_slot_check" CHECK ("user_equipped_badges"."slot" >= 1 AND "user_equipped_badges"."slot" <= 3)
);
--> statement-breakpoint
CREATE TABLE "user_equipped_frames" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"decoration_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "user_notifications" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"kind" "notification_kind" NOT NULL,
	"dedupe_key" text NOT NULL,
	"title" text NOT NULL,
	"body" text NOT NULL,
	"href" text,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"read_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_notifications_title_check" CHECK (length(btrim("user_notifications"."title")) > 0),
	CONSTRAINT "user_notifications_body_check" CHECK (length(btrim("user_notifications"."body")) > 0)
);
--> statement-breakpoint
ALTER TABLE "decorations" ADD COLUMN "kind" "decoration_kind" DEFAULT 'badge' NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "profile_public" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "email_notifications" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "user_equipped_badges" ADD CONSTRAINT "user_equipped_badges_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_equipped_badges" ADD CONSTRAINT "user_equipped_badges_owned_fk" FOREIGN KEY ("user_id","decoration_id") REFERENCES "public"."user_decorations"("user_id","decoration_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_equipped_frames" ADD CONSTRAINT "user_equipped_frames_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_equipped_frames" ADD CONSTRAINT "user_equipped_frames_decoration_id_decorations_id_fk" FOREIGN KEY ("decoration_id") REFERENCES "public"."decorations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_notifications" ADD CONSTRAINT "user_notifications_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "user_equipped_badges_user_decoration_key" ON "user_equipped_badges" USING btree ("user_id","decoration_id");--> statement-breakpoint
CREATE INDEX "user_equipped_badges_decoration_id_idx" ON "user_equipped_badges" USING btree ("decoration_id");--> statement-breakpoint
CREATE INDEX "user_equipped_frames_decoration_id_idx" ON "user_equipped_frames" USING btree ("decoration_id");--> statement-breakpoint
CREATE UNIQUE INDEX "user_notifications_dedupe_key_key" ON "user_notifications" USING btree ("dedupe_key");--> statement-breakpoint
CREATE INDEX "user_notifications_user_unread_idx" ON "user_notifications" USING btree ("user_id","created_at" DESC NULLS LAST,"id" DESC NULLS LAST) WHERE "user_notifications"."read_at" IS NULL;--> statement-breakpoint
CREATE INDEX "user_notifications_user_created_idx" ON "user_notifications" USING btree ("user_id","created_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE TRIGGER "user_equipped_badges_set_updated_at" BEFORE UPDATE ON "user_equipped_badges" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
CREATE TRIGGER "user_equipped_frames_set_updated_at" BEFORE UPDATE ON "user_equipped_frames" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
DROP MATERIALIZED VIEW "leaderboard_all_time";--> statement-breakpoint
DROP MATERIALIZED VIEW "leaderboard_monthly";--> statement-breakpoint
CREATE MATERIALIZED VIEW "leaderboard_all_time" AS
WITH running AS (
  SELECT "user_id", "points", "created_at",
         SUM("points") OVER (PARTITION BY "user_id" ORDER BY "created_at", "id" ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS running_points
  FROM "point_events"
),
totals AS (
  SELECT "user_id", SUM("points")::bigint AS total_points, COUNT(*)::bigint AS event_count, MAX("created_at") AS last_event_at
  FROM "point_events"
  GROUP BY "user_id"
)
SELECT t."user_id", t.total_points, t.event_count, t.last_event_at,
       COALESCE(MIN(r."created_at") FILTER (WHERE r.running_points = t.total_points), t.last_event_at) AS reached_at
FROM totals t
JOIN running r ON r."user_id" = t."user_id"
GROUP BY t."user_id", t.total_points, t.event_count, t.last_event_at
WITH DATA;--> statement-breakpoint
CREATE UNIQUE INDEX "leaderboard_all_time_user_id_key" ON "leaderboard_all_time" ("user_id");--> statement-breakpoint
CREATE INDEX "leaderboard_all_time_rank_idx" ON "leaderboard_all_time" ("total_points" DESC, "reached_at" ASC NULLS LAST, "user_id");--> statement-breakpoint
CREATE MATERIALIZED VIEW "leaderboard_monthly" AS
WITH bucketed AS (
  SELECT "id", "user_id", "points", "created_at",
         date_trunc('month', "created_at" AT TIME ZONE 'UTC') AT TIME ZONE 'UTC' AS "month"
  FROM "point_events"
),
running AS (
  SELECT "user_id", "month", "created_at",
         SUM("points") OVER (PARTITION BY "user_id", "month" ORDER BY "created_at", "id" ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS running_points
  FROM bucketed
),
totals AS (
  SELECT "user_id", "month", SUM("points")::bigint AS total_points, COUNT(*)::bigint AS event_count
  FROM bucketed
  GROUP BY "user_id", "month"
)
SELECT t."user_id", t."month", t.total_points, t.event_count,
       COALESCE(MIN(r."created_at") FILTER (WHERE r.running_points = t.total_points), MAX(r."created_at")) AS reached_at
FROM totals t
JOIN running r ON r."user_id" = t."user_id" AND r."month" = t."month"
GROUP BY t."user_id", t."month", t.total_points, t.event_count
WITH DATA;--> statement-breakpoint
CREATE UNIQUE INDEX "leaderboard_monthly_user_id_month_key" ON "leaderboard_monthly" ("user_id", "month");--> statement-breakpoint
CREATE INDEX "leaderboard_monthly_rank_idx" ON "leaderboard_monthly" ("month", "total_points" DESC, "reached_at" ASC NULLS LAST, "user_id");--> statement-breakpoint
CREATE MATERIALIZED VIEW "leaderboard_language" AS
WITH language_events AS (
  SELECT pe."id", pe."user_id", pe."points", pe."created_at",
         COALESCE(NULLIF(btrim(pe."meta"->>'repoLanguage'), ''), NULLIF(btrim(r."primary_language"), '')) AS "language"
  FROM "point_events" pe
  LEFT JOIN "claims" c ON c."id" = pe."claim_id"
  LEFT JOIN "issues" i ON i."id" = c."issue_id"
  LEFT JOIN "repos" r ON r."id" = i."repo_id"
  WHERE COALESCE(NULLIF(btrim(pe."meta"->>'repoLanguage'), ''), NULLIF(btrim(r."primary_language"), '')) IS NOT NULL
),
running AS (
  SELECT "user_id", "language", "created_at",
         SUM("points") OVER (PARTITION BY "user_id", "language" ORDER BY "created_at", "id" ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS running_points
  FROM language_events
),
totals AS (
  SELECT "user_id", "language", SUM("points")::bigint AS total_points, COUNT(*)::bigint AS event_count,
         MAX("created_at") AS last_event_at
  FROM language_events
  GROUP BY "user_id", "language"
)
SELECT t."user_id", t."language", t.total_points, t.event_count, t.last_event_at,
       COALESCE(MIN(r."created_at") FILTER (WHERE r.running_points = t.total_points), t.last_event_at) AS reached_at
FROM totals t
JOIN running r ON r."user_id" = t."user_id" AND r."language" = t."language"
GROUP BY t."user_id", t."language", t.total_points, t.event_count, t.last_event_at
WITH DATA;--> statement-breakpoint
CREATE UNIQUE INDEX "leaderboard_language_user_id_language_key" ON "leaderboard_language" ("user_id", "language");--> statement-breakpoint
CREATE INDEX "leaderboard_language_rank_idx" ON "leaderboard_language" ("language", "total_points" DESC, "reached_at" ASC NULLS LAST, "user_id");