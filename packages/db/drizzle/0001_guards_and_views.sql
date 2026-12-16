-- updated_at triggers for every mutable table.
CREATE OR REPLACE FUNCTION set_updated_at() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER users_set_updated_at BEFORE UPDATE ON "users" FOR EACH ROW EXECUTE FUNCTION set_updated_at();
--> statement-breakpoint
CREATE TRIGGER accounts_set_updated_at BEFORE UPDATE ON "accounts" FOR EACH ROW EXECUTE FUNCTION set_updated_at();
--> statement-breakpoint
CREATE TRIGGER sessions_set_updated_at BEFORE UPDATE ON "sessions" FOR EACH ROW EXECUTE FUNCTION set_updated_at();
--> statement-breakpoint
CREATE TRIGGER repos_set_updated_at BEFORE UPDATE ON "repos" FOR EACH ROW EXECUTE FUNCTION set_updated_at();
--> statement-breakpoint
CREATE TRIGGER repo_maintainers_set_updated_at BEFORE UPDATE ON "repo_maintainers" FOR EACH ROW EXECUTE FUNCTION set_updated_at();
--> statement-breakpoint
CREATE TRIGGER repo_snapshots_set_updated_at BEFORE UPDATE ON "repo_snapshots" FOR EACH ROW EXECUTE FUNCTION set_updated_at();
--> statement-breakpoint
CREATE TRIGGER issues_set_updated_at BEFORE UPDATE ON "issues" FOR EACH ROW EXECUTE FUNCTION set_updated_at();
--> statement-breakpoint
CREATE TRIGGER claims_set_updated_at BEFORE UPDATE ON "claims" FOR EACH ROW EXECUTE FUNCTION set_updated_at();
--> statement-breakpoint
CREATE TRIGGER submissions_set_updated_at BEFORE UPDATE ON "submissions" FOR EACH ROW EXECUTE FUNCTION set_updated_at();
--> statement-breakpoint
CREATE TRIGGER decorations_set_updated_at BEFORE UPDATE ON "decorations" FOR EACH ROW EXECUTE FUNCTION set_updated_at();
--> statement-breakpoint
CREATE TRIGGER job_runs_set_updated_at BEFORE UPDATE ON "job_runs" FOR EACH ROW EXECUTE FUNCTION set_updated_at();
--> statement-breakpoint
CREATE TRIGGER http_cache_set_updated_at BEFORE UPDATE ON "http_cache" FOR EACH ROW EXECUTE FUNCTION set_updated_at();
--> statement-breakpoint
-- point_events is append-only: reject UPDATE, DELETE and TRUNCATE.
CREATE OR REPLACE FUNCTION prevent_point_events_mutation() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'point_events is append-only: % is not allowed', TG_OP
    USING ERRCODE = 'restrict_violation';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER point_events_no_update_delete BEFORE UPDATE OR DELETE ON "point_events" FOR EACH ROW EXECUTE FUNCTION prevent_point_events_mutation();
--> statement-breakpoint
CREATE TRIGGER point_events_no_truncate BEFORE TRUNCATE ON "point_events" FOR EACH STATEMENT EXECUTE FUNCTION prevent_point_events_mutation();
--> statement-breakpoint
CREATE MATERIALIZED VIEW leaderboard_all_time AS
SELECT
  user_id,
  SUM(points)::bigint AS total_points,
  COUNT(*)::bigint AS event_count,
  MAX(created_at) AS last_event_at
FROM point_events
GROUP BY user_id
WITH DATA;
--> statement-breakpoint
CREATE UNIQUE INDEX leaderboard_all_time_user_id_key ON leaderboard_all_time (user_id);
--> statement-breakpoint
CREATE MATERIALIZED VIEW leaderboard_monthly AS
SELECT
  user_id,
  date_trunc('month', created_at AT TIME ZONE 'UTC') AT TIME ZONE 'UTC' AS month,
  SUM(points)::bigint AS total_points,
  COUNT(*)::bigint AS event_count
FROM point_events
GROUP BY user_id, date_trunc('month', created_at AT TIME ZONE 'UTC')
WITH DATA;
--> statement-breakpoint
CREATE UNIQUE INDEX leaderboard_monthly_user_id_month_key ON leaderboard_monthly (user_id, month);
