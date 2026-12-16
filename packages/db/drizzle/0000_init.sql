CREATE EXTENSION IF NOT EXISTS citext;--> statement-breakpoint
CREATE TYPE "public"."claim_status" AS ENUM('active', 'merged', 'abandoned', 'expired', 'rejected');--> statement-breakpoint
CREATE TYPE "public"."decoration_rarity" AS ENUM('common', 'rare', 'epic', 'legendary');--> statement-breakpoint
CREATE TYPE "public"."issue_difficulty" AS ENUM('easy', 'medium', 'hard');--> statement-breakpoint
CREATE TYPE "public"."difficulty_source" AS ENUM('heuristic', 'label', 'manual');--> statement-breakpoint
CREATE TYPE "public"."issue_state" AS ENUM('open', 'closed');--> statement-breakpoint
CREATE TYPE "public"."job_status" AS ENUM('running', 'succeeded', 'failed');--> statement-breakpoint
CREATE TYPE "public"."maintainer_source" AS ENUM('contributor', 'codeowners', 'submitter');--> statement-breakpoint
CREATE TYPE "public"."point_reason" AS ENUM('merged_pr', 'revert', 'bonus', 'adjustment');--> statement-breakpoint
CREATE TYPE "public"."repo_status" AS ENUM('listed', 'hidden', 'removed');--> statement-breakpoint
CREATE TYPE "public"."submission_status" AS ENUM('pending', 'approved', 'rejected', 'auto_rejected');--> statement-breakpoint
CREATE TYPE "public"."user_role" AS ENUM('user', 'reviewer', 'admin');--> statement-breakpoint
CREATE TABLE "claims" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"issue_id" uuid NOT NULL,
	"difficulty_at_claim" "issue_difficulty" NOT NULL,
	"points_at_claim" integer NOT NULL,
	"claimed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"status" "claim_status" DEFAULT 'active' NOT NULL,
	"resolved_pr_node_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "claims_points_at_claim_check" CHECK ("claims"."points_at_claim" >= 0),
	CONSTRAINT "claims_merged_pr_check" CHECK ("claims"."status" <> 'merged' OR "claims"."resolved_pr_node_id" IS NOT NULL)
);
--> statement-breakpoint
CREATE TABLE "decorations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"key" text NOT NULL,
	"name" text NOT NULL,
	"description" text NOT NULL,
	"rarity" "decoration_rarity" NOT NULL,
	"asset_ref" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "user_decorations" (
	"user_id" uuid NOT NULL,
	"decoration_id" uuid NOT NULL,
	"awarded_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_decorations_pkey" PRIMARY KEY("user_id","decoration_id")
);
--> statement-breakpoint
CREATE TABLE "issues" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"github_id" bigint NOT NULL,
	"node_id" text NOT NULL,
	"repo_id" uuid NOT NULL,
	"number" integer NOT NULL,
	"title" text NOT NULL,
	"body_excerpt" text,
	"state" "issue_state" NOT NULL,
	"labels" text[] DEFAULT '{}'::text[] NOT NULL,
	"comments_count" integer DEFAULT 0 NOT NULL,
	"author_login" "citext",
	"github_created_at" timestamp with time zone NOT NULL,
	"github_updated_at" timestamp with time zone NOT NULL,
	"difficulty" "issue_difficulty" NOT NULL,
	"difficulty_source" "difficulty_source" DEFAULT 'heuristic' NOT NULL,
	"points" integer NOT NULL,
	"last_synced_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "issues_number_check" CHECK ("issues"."number" > 0),
	CONSTRAINT "issues_comments_count_check" CHECK ("issues"."comments_count" >= 0),
	CONSTRAINT "issues_points_check" CHECK ("issues"."points" >= 0)
);
--> statement-breakpoint
CREATE TABLE "point_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"claim_id" uuid,
	"pr_node_id" text NOT NULL,
	"pr_url" text NOT NULL,
	"points" integer NOT NULL,
	"reason" "point_reason" NOT NULL,
	"meta" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "repo_maintainers" (
	"repo_id" uuid NOT NULL,
	"github_login" "citext" NOT NULL,
	"source" "maintainer_source" NOT NULL,
	"rank" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "repo_maintainers_pkey" PRIMARY KEY("repo_id","github_login","source"),
	CONSTRAINT "repo_maintainers_rank_check" CHECK ("repo_maintainers"."rank" >= 0)
);
--> statement-breakpoint
CREATE TABLE "repo_snapshots" (
	"repo_id" uuid NOT NULL,
	"day" date NOT NULL,
	"stars" integer NOT NULL,
	"forks" integer NOT NULL,
	"open_issues" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "repo_snapshots_pkey" PRIMARY KEY("repo_id","day"),
	CONSTRAINT "repo_snapshots_stars_check" CHECK ("repo_snapshots"."stars" >= 0),
	CONSTRAINT "repo_snapshots_forks_check" CHECK ("repo_snapshots"."forks" >= 0),
	CONSTRAINT "repo_snapshots_open_issues_check" CHECK ("repo_snapshots"."open_issues" >= 0)
);
--> statement-breakpoint
CREATE TABLE "repos" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"github_id" bigint NOT NULL,
	"node_id" text NOT NULL,
	"owner" "citext" NOT NULL,
	"name" "citext" NOT NULL,
	"full_name" "citext" NOT NULL,
	"description" text,
	"summary" text,
	"primary_language" text,
	"topics" text[] DEFAULT '{}'::text[] NOT NULL,
	"license_spdx" text,
	"stars" integer DEFAULT 0 NOT NULL,
	"forks" integer DEFAULT 0 NOT NULL,
	"open_issues_count" integer DEFAULT 0 NOT NULL,
	"pushed_at" timestamp with time zone,
	"github_created_at" timestamp with time zone,
	"default_branch" text DEFAULT 'main' NOT NULL,
	"is_archived" boolean DEFAULT false NOT NULL,
	"is_fork" boolean DEFAULT false NOT NULL,
	"status" "repo_status" DEFAULT 'hidden' NOT NULL,
	"listed_at" timestamp with time zone,
	"last_synced_at" timestamp with time zone,
	"sync_etag" text,
	"trending_score" numeric(14, 4) DEFAULT '0' NOT NULL,
	"search_vector" "tsvector" GENERATED ALWAYS AS (setweight(to_tsvector('english', coalesce(name::text, '')), 'A') ||
          setweight(to_tsvector('english', coalesce(description, '')), 'B') ||
          setweight(to_tsvector('english', coalesce(summary, '')), 'C')) STORED,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "repos_stars_check" CHECK ("repos"."stars" >= 0),
	CONSTRAINT "repos_forks_check" CHECK ("repos"."forks" >= 0),
	CONSTRAINT "repos_open_issues_count_check" CHECK ("repos"."open_issues_count" >= 0),
	CONSTRAINT "repos_listed_at_check" CHECK ("repos"."status" <> 'listed' OR "repos"."listed_at" IS NOT NULL)
);
--> statement-breakpoint
CREATE TABLE "submissions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"submitted_by" uuid NOT NULL,
	"repo_url" text NOT NULL,
	"owner" "citext" NOT NULL,
	"name" "citext" NOT NULL,
	"pitch" text NOT NULL,
	"submitter_is_owner" boolean,
	"status" "submission_status" DEFAULT 'pending' NOT NULL,
	"reject_reason" text,
	"reviewed_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"reviewed_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "submissions_reviewed_pair_check" CHECK ("submissions"."reviewed_by" IS NULL OR "submissions"."reviewed_at" IS NOT NULL),
	CONSTRAINT "submissions_reject_reason_check" CHECK ("submissions"."reject_reason" IS NULL OR "submissions"."status" IN ('rejected', 'auto_rejected')),
	CONSTRAINT "submissions_pending_check" CHECK ("submissions"."status" <> 'pending' OR ("submissions"."reviewed_at" IS NULL AND "submissions"."reviewed_by" IS NULL AND "submissions"."reject_reason" IS NULL))
);
--> statement-breakpoint
CREATE TABLE "audit_log" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"actor_id" uuid,
	"action" text NOT NULL,
	"target" text,
	"meta" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "http_cache" (
	"cache_key" text PRIMARY KEY NOT NULL,
	"etag" text,
	"last_modified" text,
	"body_hash" text,
	"fetched_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "http_cache_validator_check" CHECK ("http_cache"."etag" IS NOT NULL OR "http_cache"."last_modified" IS NOT NULL OR "http_cache"."body_hash" IS NOT NULL)
);
--> statement-breakpoint
CREATE TABLE "job_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	"status" "job_status" DEFAULT 'running' NOT NULL,
	"stats" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "job_runs_finished_at_check" CHECK ("job_runs"."finished_at" IS NULL OR "job_runs"."finished_at" >= "job_runs"."started_at"),
	CONSTRAINT "job_runs_status_finished_check" CHECK (("job_runs"."status" = 'running' AND "job_runs"."finished_at" IS NULL) OR ("job_runs"."status" <> 'running' AND "job_runs"."finished_at" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "accounts" (
	"provider" text NOT NULL,
	"provider_account_id" text NOT NULL,
	"user_id" uuid NOT NULL,
	"type" text NOT NULL,
	"scope" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "accounts_pkey" PRIMARY KEY("provider","provider_account_id")
);
--> statement-breakpoint
CREATE TABLE "sessions" (
	"session_token" text PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"expires" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"github_id" bigint NOT NULL,
	"login" "citext" NOT NULL,
	"avatar_url" text,
	"role" "user_role" DEFAULT 'user' NOT NULL,
	"name" text,
	"email" "citext",
	"email_verified" timestamp with time zone,
	"image" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"banned_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "verification_tokens" (
	"identifier" text NOT NULL,
	"token" text NOT NULL,
	"expires" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "verification_tokens_pkey" PRIMARY KEY("identifier","token")
);
--> statement-breakpoint
ALTER TABLE "claims" ADD CONSTRAINT "claims_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "claims" ADD CONSTRAINT "claims_issue_id_issues_id_fk" FOREIGN KEY ("issue_id") REFERENCES "public"."issues"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_decorations" ADD CONSTRAINT "user_decorations_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_decorations" ADD CONSTRAINT "user_decorations_decoration_id_decorations_id_fk" FOREIGN KEY ("decoration_id") REFERENCES "public"."decorations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issues" ADD CONSTRAINT "issues_repo_id_repos_id_fk" FOREIGN KEY ("repo_id") REFERENCES "public"."repos"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "point_events" ADD CONSTRAINT "point_events_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "point_events" ADD CONSTRAINT "point_events_claim_id_claims_id_fk" FOREIGN KEY ("claim_id") REFERENCES "public"."claims"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repo_maintainers" ADD CONSTRAINT "repo_maintainers_repo_id_repos_id_fk" FOREIGN KEY ("repo_id") REFERENCES "public"."repos"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repo_snapshots" ADD CONSTRAINT "repo_snapshots_repo_id_repos_id_fk" FOREIGN KEY ("repo_id") REFERENCES "public"."repos"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "submissions" ADD CONSTRAINT "submissions_submitted_by_users_id_fk" FOREIGN KEY ("submitted_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "submissions" ADD CONSTRAINT "submissions_reviewed_by_users_id_fk" FOREIGN KEY ("reviewed_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "accounts" ADD CONSTRAINT "accounts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "claims_user_id_issue_id_key" ON "claims" USING btree ("user_id","issue_id");--> statement-breakpoint
CREATE INDEX "claims_user_status_idx" ON "claims" USING btree ("user_id","status");--> statement-breakpoint
CREATE INDEX "claims_issue_id_idx" ON "claims" USING btree ("issue_id");--> statement-breakpoint
CREATE UNIQUE INDEX "decorations_key_key" ON "decorations" USING btree ("key");--> statement-breakpoint
CREATE INDEX "user_decorations_decoration_id_idx" ON "user_decorations" USING btree ("decoration_id");--> statement-breakpoint
CREATE UNIQUE INDEX "issues_github_id_key" ON "issues" USING btree ("github_id");--> statement-breakpoint
CREATE UNIQUE INDEX "issues_node_id_key" ON "issues" USING btree ("node_id");--> statement-breakpoint
CREATE UNIQUE INDEX "issues_repo_id_number_key" ON "issues" USING btree ("repo_id","number");--> statement-breakpoint
CREATE INDEX "issues_repo_state_idx" ON "issues" USING btree ("repo_id","state");--> statement-breakpoint
CREATE INDEX "issues_state_difficulty_idx" ON "issues" USING btree ("state","difficulty");--> statement-breakpoint
CREATE INDEX "issues_labels_gin_idx" ON "issues" USING gin ("labels");--> statement-breakpoint
CREATE INDEX "issues_github_updated_at_idx" ON "issues" USING btree ("github_updated_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "point_events_user_id_pr_node_id_reason_key" ON "point_events" USING btree ("user_id","pr_node_id","reason");--> statement-breakpoint
CREATE INDEX "point_events_user_id_created_at_idx" ON "point_events" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "point_events_created_at_idx" ON "point_events" USING btree ("created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "repos_github_id_key" ON "repos" USING btree ("github_id");--> statement-breakpoint
CREATE UNIQUE INDEX "repos_node_id_key" ON "repos" USING btree ("node_id");--> statement-breakpoint
CREATE UNIQUE INDEX "repos_full_name_key" ON "repos" USING btree ("full_name");--> statement-breakpoint
CREATE INDEX "repos_status_trending_idx" ON "repos" USING btree ("status","trending_score" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "repos_primary_language_idx" ON "repos" USING btree ("primary_language");--> statement-breakpoint
CREATE INDEX "repos_topics_gin_idx" ON "repos" USING gin ("topics");--> statement-breakpoint
CREATE INDEX "repos_search_vector_gin_idx" ON "repos" USING gin ("search_vector");--> statement-breakpoint
CREATE UNIQUE INDEX "submissions_pending_repo_url_key" ON "submissions" USING btree (lower("repo_url")) WHERE "submissions"."status" = 'pending';--> statement-breakpoint
CREATE INDEX "submissions_status_created_at_idx" ON "submissions" USING btree ("status","created_at");--> statement-breakpoint
CREATE INDEX "audit_log_created_at_idx" ON "audit_log" USING btree ("created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "job_runs_name_started_at_idx" ON "job_runs" USING btree ("name","started_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "accounts_user_id_idx" ON "accounts" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "sessions_user_id_idx" ON "sessions" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "users_github_id_key" ON "users" USING btree ("github_id");--> statement-breakpoint
CREATE UNIQUE INDEX "users_login_key" ON "users" USING btree ("login");--> statement-breakpoint
CREATE UNIQUE INDEX "users_email_key" ON "users" USING btree ("email") WHERE "users"."email" IS NOT NULL;