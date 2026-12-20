-- Least-privilege runtime roles for Part 10.
--
-- These are NOLOGIN group roles. Deployment creates separate login roles with
-- credentials held only in the hosting secret store and grants membership:
--   osquest_web_login    -> osquest_web
--   osquest_worker_login -> osquest_worker
-- See docs/ops/DEPLOY.md. The web role can read all public data but only write
-- the user-facing tables it owns; it has no INSERT/UPDATE/DELETE/TRUNCATE on
-- point_events. The worker role can append to point_events but cannot mutate
-- it, and owns the leaderboard materialized views so it can refresh them.
--
-- This migration is intentionally idempotent: schemas are recreated in tests
-- and migrations may be re-applied to an existing database.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'osquest_web') THEN
    CREATE ROLE osquest_web NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'osquest_worker') THEN
    CREATE ROLE osquest_worker NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
  END IF;
END
$$;
--> statement-breakpoint
-- Runtime roles may use the public schema but never create objects in it.
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO osquest_web, osquest_worker;
--> statement-breakpoint
-- Reset explicit privileges so re-runs converge to the same matrix.
REVOKE ALL PRIVILEGES ON ALL TABLES IN SCHEMA public FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL PRIVILEGES ON ALL TABLES IN SCHEMA public FROM osquest_web, osquest_worker;
--> statement-breakpoint
REVOKE ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public FROM osquest_web, osquest_worker;
--> statement-breakpoint
-- Both runtime roles read every public table/view/materialized view.
GRANT SELECT ON ALL TABLES IN SCHEMA public TO osquest_web, osquest_worker;
--> statement-breakpoint
-- Web writes: identity/session, claims, submissions, admin review, rate limits,
-- notifications, profile equipment and account deletion. point_events and
-- worker-owned ingestion tables stay read-only; users are never hard-deleted.
GRANT INSERT, UPDATE ON TABLE users TO osquest_web;
--> statement-breakpoint
GRANT INSERT, DELETE ON TABLE accounts TO osquest_web;
--> statement-breakpoint
GRANT INSERT, UPDATE, DELETE ON TABLE sessions TO osquest_web;
--> statement-breakpoint
GRANT INSERT, UPDATE ON TABLE claims TO osquest_web;
--> statement-breakpoint
GRANT INSERT, UPDATE ON TABLE submissions TO osquest_web;
--> statement-breakpoint
GRANT INSERT, UPDATE ON TABLE repos TO osquest_web;
--> statement-breakpoint
GRANT INSERT, UPDATE, DELETE ON TABLE repo_ingestion_queue TO osquest_web;
--> statement-breakpoint
GRANT INSERT ON TABLE audit_log TO osquest_web;
--> statement-breakpoint
GRANT INSERT, UPDATE ON TABLE rate_limit_buckets TO osquest_web;
--> statement-breakpoint
GRANT UPDATE, DELETE ON TABLE user_notifications TO osquest_web;
--> statement-breakpoint
GRANT INSERT, UPDATE, DELETE ON TABLE user_equipped_frames TO osquest_web;
--> statement-breakpoint
GRANT INSERT, DELETE ON TABLE user_equipped_badges TO osquest_web;
--> statement-breakpoint
GRANT DELETE ON TABLE user_decorations TO osquest_web;
--> statement-breakpoint
GRANT INSERT, DELETE ON TABLE email_deliveries TO osquest_web;
--> statement-breakpoint
-- Worker writes: ingestion/sync, claim verification and ledger inserts,
-- gamification awards, email delivery, job bookkeeping. The worker can append
-- to point_events only; triggers remain the final guard against mutation.
GRANT INSERT, UPDATE ON TABLE repos TO osquest_worker;
--> statement-breakpoint
GRANT INSERT, UPDATE ON TABLE issues TO osquest_worker;
--> statement-breakpoint
GRANT INSERT, DELETE ON TABLE repo_maintainers TO osquest_worker;
--> statement-breakpoint
GRANT INSERT, UPDATE ON TABLE repo_snapshots TO osquest_worker;
--> statement-breakpoint
GRANT UPDATE ON TABLE repo_ingestion_queue TO osquest_worker;
--> statement-breakpoint
GRANT UPDATE ON TABLE claims TO osquest_worker;
--> statement-breakpoint
GRANT INSERT ON TABLE point_events TO osquest_worker;
--> statement-breakpoint
GRANT UPDATE ON TABLE users TO osquest_worker;
--> statement-breakpoint
GRANT UPDATE ON TABLE submissions TO osquest_worker;
--> statement-breakpoint
GRANT INSERT ON TABLE audit_log TO osquest_worker;
--> statement-breakpoint
GRANT INSERT, UPDATE ON TABLE job_runs TO osquest_worker;
--> statement-breakpoint
GRANT INSERT, UPDATE, DELETE ON TABLE http_cache TO osquest_worker;
--> statement-breakpoint
GRANT INSERT, UPDATE ON TABLE ai_daily_usage TO osquest_worker;
--> statement-breakpoint
GRANT INSERT, UPDATE ON TABLE decorations TO osquest_worker;
--> statement-breakpoint
GRANT INSERT ON TABLE user_decorations TO osquest_worker;
--> statement-breakpoint
GRANT INSERT ON TABLE user_notifications TO osquest_worker;
--> statement-breakpoint
GRANT INSERT, UPDATE ON TABLE email_deliveries TO osquest_worker;
--> statement-breakpoint
-- Matviews have no REFRESH grant in PostgreSQL: the worker role must own them.
ALTER MATERIALIZED VIEW leaderboard_all_time OWNER TO osquest_worker;
--> statement-breakpoint
ALTER MATERIALIZED VIEW leaderboard_monthly OWNER TO osquest_worker;
--> statement-breakpoint
ALTER MATERIALIZED VIEW leaderboard_language OWNER TO osquest_worker;
--> statement-breakpoint
-- pg-boss owns its own schema. Pre-creating it under the worker group avoids
-- giving the worker login database-level CREATE privileges.
CREATE SCHEMA IF NOT EXISTS pgboss;
--> statement-breakpoint
ALTER SCHEMA pgboss OWNER TO osquest_worker;
--> statement-breakpoint
REVOKE ALL ON SCHEMA pgboss FROM PUBLIC;
--> statement-breakpoint
GRANT USAGE, CREATE ON SCHEMA pgboss TO osquest_worker;
--> statement-breakpoint
GRANT ALL PRIVILEGES ON ALL TABLES IN SCHEMA pgboss TO osquest_worker;
--> statement-breakpoint
GRANT ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA pgboss TO osquest_worker;
--> statement-breakpoint
GRANT ALL PRIVILEGES ON ALL FUNCTIONS IN SCHEMA pgboss TO osquest_worker;
--> statement-breakpoint
-- Future public tables stay readable by both roles by default; future write
-- grants must be added explicitly in the migration that needs them.
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO osquest_web, osquest_worker;
