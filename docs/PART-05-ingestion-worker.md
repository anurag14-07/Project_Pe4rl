# PART 05: Ingestion worker and job queue

Goal: a background system that keeps Postgres fresh from GitHub so visitors never wait on, or consume quota from, GitHub.
Depends on: 02, 03, 04. Blocks: 06, 07.

## A. AGENTS.md block (save as `apps/worker/AGENTS.md`)

- Entry point src/main.ts boots pg-boss, registers handlers from src/jobs/*, registers schedules, starts a tiny health HTTP server.
- One file per job in src/jobs. A handler is: parse payload (zod) -> do work in small transactions -> return stats. No business rules here; call packages/core.
- Idempotency is mandatory: upserts with ON CONFLICT, singletonKey on jobs that must not overlap, and safe re-runs after partial failure.
- Jobs must be cancellable and respect a global shutdown signal. On SIGTERM finish the current job, then exit.
- Every job writes a job_runs row (start, end, status, stats). Errors include the job name and payload id, never secrets.
- Never let one bad repo fail a batch. Catch per item, record, continue.
- Concurrency and cron times come from src/schedule.ts so they are all visible in one place.

## B. Agent prompt

````
ROLE
You are a senior backend engineer who builds reliable job systems. Read /AGENTS.md, apps/worker/AGENTS.md, packages/db/AGENTS.md and packages/github/AGENTS.md.

TASK
Implement apps/worker using pg-boss (Postgres-backed queue, no Redis).

JOBS
1. discover-repos (weekly + manual trigger): searches GitHub for candidate repos (topic:good-first-issue, label help-wanted, language filters),
   applies cheap quality gates (license present, not archived, not fork, pushed within 12 months, at least 3 open issues), and writes them as CANDIDATES
   (status "hidden") for manual curation. It never lists anything publicly on its own. Paced for the search rate limit.
2. sync-repo (payload: repoId): refresh repo facts using ETag, top contributors, CODEOWNERS/MAINTAINERS parse into repo_maintainers, summary excerpt from README (only if curated summary is empty),
   then enqueue sync-issues. Handle rename (GitHub ID is the identity), archive, and deletion (set status "removed", keep history).
3. sync-issues (payload: repoId): fetch open issues (since last sync), upsert, mark issues no longer open as closed, classify difficulty via packages/core
   (do not overwrite difficulty_source = "manual"), store frozen points per tier on the issue row.
4. schedule-sync (every 10 minutes): pick repos due for refresh with adaptive frequency: high trending or recent activity = every 30-60 minutes, quiet = every 24h.
   Enqueue sync-repo with singletonKey = repoId so duplicates collapse.
5. snapshot-stars (daily at 00:10 UTC): insert one repo_snapshots row per listed repo. Idempotent for the same day.
6. recompute-trending (every 30 minutes): compute starsGained7d/forksGained7d from snapshots (handle missing days), call core trendingScore, bulk update repos.
7. refresh-leaderboards (every 5 minutes): REFRESH MATERIALIZED VIEW CONCURRENTLY for both views.
8. revalidate-web (after sync-repo or recompute-trending): POST to the web app's /api/revalidate with REVALIDATE_SECRET and the affected tags (repo:{id}, home). Failure here must not fail the sync job.

RELIABILITY REQUIREMENTS
- Retries with exponential backoff, a dead-letter queue, and an admin-friendly query to list failed jobs.
- Rate-limit awareness: if the GitHub client throws RateLimited, delay the job until the reset time instead of retrying immediately.
- Per-job metrics in job_runs: items processed, API calls, 304 hits, errors. Log in pino JSON with a correlation id per job.
- Health endpoint (/healthz) reporting DB connectivity, last successful run time per job, and queue depth.
- Graceful shutdown and startup recovery (expired active jobs are retried by pg-boss; verify behavior in a test).
- CLI: `pnpm worker:run-job <name> [payload]` for running a job once locally.

TESTING
- Integration tests with a real Postgres and a fake GitHub client (dependency-injected): run each job twice and assert identical DB state;
  simulate a renamed repo, a deleted repo, a 304, a rate-limit error mid-batch, and a poison repo that always throws while others succeed.
- Test the adaptive scheduler's due-selection query with seeded timestamps.

ACCEPTANCE CRITERIA
- Seeding 50 real repos and running the worker for 10 minutes populates repos, issues, maintainers and snapshots with no duplicate rows.
- Killing the worker mid-sync and restarting leaves no stuck or duplicated data.
- The job_runs table shows what happened and how long each job took.
- Total GitHub calls for a full refresh of 500 repos are estimated and documented in docs/WORKER.md, with the quota math.

PROCESS
Plan first (queue names, schedules, payload schemas). Build discover and sync-repo first, then the rest.
````
