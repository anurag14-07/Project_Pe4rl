-- Wake the worker immediately when an admin queues a discovery request.
--
-- Only INSERTs of a `queued` request notify (the table default). Requeues
-- (running -> queued after a GitHub rate limit or shutdown) intentionally do
-- not notify: the job runner already schedules a deferred replacement job for
-- rate limits, and notifying on requeue would wake token-limited workers in a
-- tight loop. The once-per-minute cron remains the fallback for missed events.
CREATE OR REPLACE FUNCTION notify_repo_discovery_request_queued() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  PERFORM pg_notify('repo_discovery_request_queued', NEW.id::text);
  RETURN NULL;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION notify_repo_discovery_request_queued() FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION notify_repo_discovery_request_queued() TO osquest_web, osquest_worker;--> statement-breakpoint
DROP TRIGGER IF EXISTS "repo_discovery_requests_notify_queued" ON "repo_discovery_requests";--> statement-breakpoint
CREATE TRIGGER "repo_discovery_requests_notify_queued"
AFTER INSERT ON "repo_discovery_requests"
FOR EACH ROW
WHEN (NEW.status = 'queued')
EXECUTE FUNCTION notify_repo_discovery_request_queued();
