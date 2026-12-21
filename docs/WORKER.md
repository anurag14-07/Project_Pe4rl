# Worker (apps/worker)

Long-running Node process that keeps Postgres fresh from GitHub. Visitors never
trigger GitHub API data calls; this process is the only one using `@osquest/github`
and `GITHUB_TOKENS` (web sign-in uses Auth.js's GitHub OAuth provider only, no worker
client imports). Queue: pg-boss 12 (Postgres-backed, no Redis). Schedules, payload
schemas, and retry policy live in `apps/worker/src/schedule.ts` and
`apps/worker/src/payloads.ts`.

## Jobs

| Queue | Schedule (UTC) | Payload | Concurrency | Notes |
| --- | --- | --- | --- | --- |
| `discover-repos` | Mon 03:00 + manual | `{queries?, maxPagesPerQuery?, perPage?}` | 1 | Search gates (license present, public, not archived/fork/empty, pushed within 12 months, ≥3 open issues) set `quality_gate_status` to `pass`/`fail` for review. **Every** discovered candidate is recorded as `pending` + `hidden` with `discovery_evidence` (`{source:"search", query, page, perPage, foundAt}`), including gate failures; existing review/approval metadata is preserved, evidence/gates update only while pending, and dismissed/removed rows are never resurrected. |
| `process-discovery-requests` | every minute (`* * * * *`) + manual + queued-request NOTIFY | `{limit?: 1..10}` | 1 | Admin-triggered discovery requests from `/admin` (web only queues/reads rows; never calls GitHub). Inserting a `queued` request fires `pg_notify('repo_discovery_request_queued', id)`; each worker's dedicated LISTEN connection (`src/discovery-notify.ts`) immediately enqueues this job with a per-request pg-boss singleton throttle (`discovery-request:<id>`, 5s) to collapse replica wakes, while the every-minute cron stays the fallback. Requeues (`running → queued` after rate limits/shutdown) intentionally do not notify. Marks `running` requests older than 30 minutes `failed` (`staleTimedOut`), claims oldest `queued` request with `FOR UPDATE SKIP LOCKED`, searches the shared `DEFAULT_DISCOVER_QUERIES` (2 pages × 100 via `iterateSearchCandidates`), keeps only `passesQualityGates` candidates with an unknown GitHub ID, and atomically stores up to `result_limit` (≤50) brand-new repos as `pending` + `hidden` with search evidence, `quality_gate_status='pass'`, immutable item rows and stats `{queries, candidatesFound, rejected, skippedExisting, selected, stored}`. GitHub rate limits requeue the request then bubble for job deferral; shutdown aborts requeue; other errors fail only that request with a scrubbed message in `stats.errors` and continue. Stats: `claimed`, `completed`, `failed`, `requeued`, `staleTimedOut`, `errors`. |
| `sync-repo` | manual + `schedule-sync` | `{repoId}` | 5 | Runs only for `approved` + `listed` repos; `removed` is skipped with `skippedRemoved`, other states with `skippedNotEligible`. Facts (ETag), contributors, CODEOWNERS/MAINTAINERS, README summary if empty. Rename by GitHub ID; archived listed → `hidden` + audit (keeps `approved` review state and does not enqueue `sync-issues`); deleted → `removed` only after 2 consecutive `not_found` audits. Enqueues `sync-issues` (when still listed) + `revalidate-web`. |
| `sync-issues` | enqueued by `sync-repo` | `{repoId, maxPages?, pageSize?}` | 5 | Runs only for `approved` + `listed` repos (`skippedRemoved`/`skippedNotEligible` otherwise). Full paginated fetch (GraphQL, cap 25×50). Only after a **complete** fetch: upsert + close absent. Stores `mentioned_files_count` counted before truncation and applies `classifyIssue` on the 500–2500 step-10 scale (title, excerpt, labels, mention count). Manual/calibrated/AI ratings and their `rating_state` are preserved on refresh; new rows start `pending` when the worker AI rater is configured and `rated` when AI is disabled; refreshed heuristic/label rows reset to `rated` with AI disabled or keep their existing state with AI enabled. Page-cap/failure → stats `truncated: true`, no writes. Enqueues `rate-ai` once per approved+listed repo with `singletonKey: rate-ai:{repoId}`. |
| `rate-ai` | enqueued by `sync-issues` + manual | `{repoId?, limit?, dryRun?}` | 1 | AI issue rating (`issue-rating-v2`) for approved+listed repos only; manual and calibrated rows pinned; current AI rows skipped before any provider call. A successful rating stores `rating_state = 'rated'`, except confidence strictly below `AI_RATING_MANUAL_REVIEW_CONFIDENCE` (0.35) stores `manual_review`. Every attempt counts against the DB-backed UTC-day budget `ai_daily_usage` (`AI_DAILY_CALL_BUDGET`, default 500). Only network, timeout, HTTP 429 and HTTP 5xx failures retry (up to 3 attempts total, 500/1000 ms backoff); other 4xx responses and invalid output fail after one attempt. Three consecutive configuration-class failures of the same category (`http_400`, `http_401`, `http_403` or `http_404`) open a circuit breaker and stop the batch with `stats.circuitBreakerCategory`; failures and budget exhaustion fall back to label/heuristic, clear AI metadata, set `rating_state = 'rating_failed'`, and leave the issue for a later run. `stats.errors[].kind` stores categories `budget`, `invalid_json`, `http_NNN`, `network`, `timeout`; a budget-blocked retry preserves the earlier category. Budget exhaustion stops the batch, and per-issue failures never fail the batch. Enqueues `revalidate-web` with `home`, `issues`, `repo-page` + affected `repo:{id}` tags in chunks of ≤20. |
| `schedule-sync` | every 10 min | `{batchLimit?}` | 1 | Quota guard first (if tripped, returns without draining outbox). Drains pending `repo_ingestion_queue` outbox rows in `(requested_at, repo_id)` order: approved+listed rows enqueue `sync-repo` (priority 10 first sync, 5 hot, 1 quiet), and every pending row is stamped `processed_at` even if no longer eligible. Then picks due approved+listed repos (hot 45m / quiet 24h; `listDueRepos` excludes non-approved/non-listed) excluding outbox-handled repos, enqueuing with `singletonKey=sync-repo:{repoId}`. Stats include `outboxProcessed`, `outboxEnqueued`. |
| `snapshot-stars` | daily 00:10 | `{}` | 1 | One `repo_snapshots` row per listed repo (listed rows are approved by DB check) per UTC day; same-day rerun inserts nothing. |
| `recompute-trending` | every 30 min | `{}` | 1 | 7d gains from snapshots for listed repos (missing baseline → 0), `@osquest/core` `trendingScore`, bulk update. Enqueues revalidate `home`. |
| `refresh-leaderboards` | every 5 min | `{}` | 1 | `REFRESH MATERIALIZED VIEW CONCURRENTLY` for `leaderboard_all_time`, `leaderboard_monthly` and `leaderboard_language`. |
| `evaluate-decorations` | nightly `15 4 * * *` + enqueued after awards | `{userId?: uuid, batchSize?: 1..1000}` | 1 | Syncs `decorations` from `DECORATION_CATALOG`, then evaluates pure `evaluateDecorations` for one user (`userId`) or non-banned users with ledger rows in keyset pages (default 200). `awardDecorations` inserts `user_decorations` with `ON CONFLICT DO NOTHING` and emits `decoration_unlocked` notifications/optional emails only for newly inserted keys; per-user errors go to `stats.errors` and the batch continues. `verify-claims` enqueues `{userId}` with singleton key `evaluate-decorations:<userId>` after any award. Stats: `itemsProcessed`, `decorationsAwarded`, `notificationsCreated`, `emailsQueued`, `errors`. |
| `revalidate-web` | enqueued | `{tags, reason?}` | 2 | `POST {SITE_URL}/api/revalidate`, `Authorization: Bearer REVALIDATE_SECRET`, JSON `{tags}`. Own job: failure never fails a sync. Dev failures log at debug only. |
| `rerate-issues` | manual only (`pnpm worker:rerate` / `worker:run-job rerate-issues`) | `{batchSize?}` | 1 | Keyset re-rating of `rating_source IN ('heuristic','label')` rows; manual/AI/calibrated rows and frozen claims untouched; idempotent. Enqueues `revalidate-web` with `home`, `issues`, `repo-page` + affected `repo:{id}` tags in chunks of ≤20. |
| `verify-claims` | every 10 min (`normal`) + every 2 min (`fast-lane`) | `{}` / `{fastLane?: boolean, limit?: 1..500}` | 1 | Non-banned users with active claims selected oldest `claims_checked_at` first (`NULLS FIRST`, userId tiebreak, default limit 100); `fastLane` restricts to users with an active claim created in the last 24h. Fetches the user's PUBLIC merged PRs via worker tokens (`userMergedPullRequests(login, {mergedSince: earliest active claimed_at, maxPages: 5})`), qualifies each active claim with core `selectQualifyingMergedPr`, rejects a qualifying PR with no `mergedBy` (`merged_by_unknown`, audited), otherwise calls `awardMergedClaim` (frozen `points_at_claim`, core `awardForMergedPr`, ledger `ON CONFLICT DO NOTHING` + claim `merged` or core-block `rejected` + audit). After any award for a user, runs 90-day anti-abuse hooks (`detectReciprocalPairs` → `reciprocal_merges`, `isBurstFarming` → `burst_farming`; flags only, never auto-ban). After any award for a user, `verify-claims` enqueues `evaluate-decorations` (`{userId}`, singleton key `evaluate-decorations:<userId>`). Records per-user errors in `stats.errors` and always advances `claims_checked_at` in `finally`; bubbles rate limits. Stats: `usersChecked`, `claimsChecked`, `awarded`, `rejected`, `alreadyAwarded`, `abuseFlagged`, `fastLane`. |
| `detect-reversals` | daily 04:00 | `{limit?: 1..500}` | 1 | Keyset-paginates merged claims updated within the last 60 days without a `revert` ledger row (`listReversalCandidates`, `(updated_at DESC, id DESC)`, default 100). Candidate checks in order: closing issue `open` → cause `reopened`; else PR not merged or not closed → `force_closed`; else timeline scan for a merged revert PR (`detectRevertPullRequest`) → `reverted` (truncated scans are counted and left unchanged). Writes one negative `revert` row via `reverseAwardForClaim` (core `reverseAward`, `ON CONFLICT DO NOTHING`, audit `claim.award_reversed`, claim stays `merged`). Per-item errors continue; rate limits bubble. Stats: `candidates`, `pages`, `reversed`, `alreadyReversed`, `unchanged`, `truncated`. |
| `expire-claims` | hourly (`0 * * * *`) | `{}` | 1 | Single conditional UPDATE: active claims with `claimed_at <= now - 30 days` move to `expired` with `status_reason = 'stale_no_linked_pr'`; reruns update zero rows. Stats: `itemsProcessed`, `expiredCount`, `claimIds`. |
| `check-submissions` | every minute (`* * * * *`) | `{limit?: 1..100}` | 1 | Claims queued or stale (`checking` older than 10 min) pending submissions oldest first with `FOR UPDATE SKIP LOCKED` (default 25). For each, fetches repository facts + README excerpt once (ETag 304 reuses stored repo facts), evaluates pure `@osquest/core` `evaluateSubmissionGates` (license, not archived, not fork, pushed within 365 days, ≥3 open issues, README present), stores normalized facts/gates and marks `checked` (queues curator email when `CURATOR_EMAIL` is set) or `auto_rejected` with the combined specific reason (queues submitter email). Per-item failures call `failSubmissionCheck` (`check_state='failed'`, `check_error`, audit) and continue; rate limits bubble. Stats: `claimed`, `checked`, `autoRejected`, `emailsQueued`, `failed`. |
| `send-emails` | every minute (`* * * * *`) | `{limit?: 1..200}` | 1 | Drains due `email_deliveries` rows (`pending`/`failed`, `next_attempt_at <= now`, `attempts < 5`, default 25) via Resend REST `POST https://api.resend.com/emails` with `Idempotency-Key` equal to the unique delivery key (`submission:<id>:<event>`). Success stores provider id + `sent_at`; failure stores the error and schedules exponential retry (60s × 2^attempts, capped 3600s). Without `RESEND_API_KEY` it leaves rows queued and records `skippedNoConfig`; never logs secrets. Stats: `due`, `sent`, `failedAttempts`, `alreadySent`, `skippedNoConfig`. |

Every queue has retry with exponential backoff (queue-configured) and a
dead-letter queue named `{queue}-dead-letter`. Failed jobs also land in
`job_runs` with `status='failed'`.

## Running

```bash
pnpm dev:worker                       # tsx watch, all jobs
pnpm --filter @osquest/worker dev -- --only=sync-repo,sync-issues
WORKER_ONLY_JOBS=sync-repo,sync-issues pnpm dev:worker
pnpm worker:run-job sync-repo '{"repoId":"<uuid>"}'
pnpm worker:add-repo owner/name            # human seed: approved+listed; promotes hidden rows, re-lists removed
pnpm worker:add-repo owner/name --hidden   # pending candidate only; never downgrades listed; refuses dismissed
pnpm worker:list-candidates [--status=hidden|listed|removed] [--limit=50]
pnpm worker:rerate                      # recompute heuristic/label ratings for future claims
pnpm worker:rate-ai [--dry-run] [--limit N]  # AI-rate approved+listed-repo issues (--limit=N also works)
GET /healthz  # DB check, per-job last success, pg-boss queue depth (WORKER_PORT, default 8081)
```

`worker:rate-ai --dry-run` prints each preview's title, rating and reason
without writing issues or revalidating, but still consumes the daily call
budget. Failed calls in dry-run also print the provider response body truncated
to 300 characters (never the request, headers or key). `--limit N` bounds
actionable issues processed in that run. The summary line prints per-category
error counts, a circuit-breaker category when tripped, and the next UTC
budget-day reset in UTC and machine local time. AI is
optional: when `AI_BASE_URL`, `AI_MODEL` and `AI_API_KEY` are all unset
(`@osquest/config` `loadAiConfig()`), AI is disabled and label/heuristic
ratings are used; a partial configuration fails fast naming the variable only.
The client posts to `{AI_BASE_URL}/chat/completions` (`temperature: 0`,
`max_tokens: 400`, no `response_format`). See `docs/RULES.md` §1 and
`docs/ENV.md`.

`worker:add-repo` output prints the final `status`, `review`, `gate`, `repoId`,
stars/open issues and any deferred/review reason. `worker:list-candidates`
prints one tab-separated row per candidate with status, review state, quality
gate, approval/review timestamps, deferral, reason, `discovery_evidence` JSON,
stars, forks, open issues, license, pushed date and id. Dismissed rows are
refused by `add-repo`; use the `/admin` override flow with a reason instead.

Ctrl+C / SIGTERM: handlers check the shutdown signal between items, pg-boss
stops gracefully (30s), then the health server, boss, and DB pool close.

## Reliability rules implemented

- **Idempotency:** upserts on `github_id`/`node_id`/`(repo_id, day)`; maintainer
  sets replaced per source in a transaction; re-running any job converges to the
  same app state (verified by integration tests running each job twice).
- **Approval gates and durable outbox:** only repos with `review_state = 'approved'`
  and `status = 'listed'` are ingested; `sync-repo`, `sync-issues`, `rate-ai` and
  `schedule-sync` skip pending/dismissed/hidden/removed rows (removed records
  `skippedRemoved`, other ineligible rows `skippedNotEligible`). Admin approval
  upserts one `repo_ingestion_queue` row per repo; `schedule-sync` drains pending
  rows after its quota guard in `(requested_at, repo_id)` order, enqueues
  approved+listed rows with `sync-repo` singleton priority (10 first sync, 5 hot,
  1 quiet), and stamps every pending row `processed_at` even when no longer
  eligible. Approval therefore survives pg-boss/worker restarts, and dismissals
  leave no permanently pending outbox row. Dismissed repos are never resurrected
  by `discover-repos`, `sync-repo` or `worker:add-repo`.
- **Admin discovery requests (Find repos):** web `POST /api/admin/discovery` only
  creates or reuses one durable `repo_discovery_requests` row (partial unique index
  `repo_discovery_requests_single_active_idx` allows at most one `queued`/`running`
  request) and `GET` reads the latest request/items; it never calls GitHub. The worker
  claims requests with `FOR UPDATE SKIP LOCKED`, expires abandoned `running` rows after
  30 minutes, and stores candidates plus immutable item rows in one transaction with
  `ON CONFLICT DO NOTHING` on repository identities, so reruns/retries never touch
  existing, approved, dismissed or removed repos or duplicate results. Rate limits
  requeue the request before bubbling; per-request failures are isolated.
- **Poison isolation:** sync jobs are per-repo; batch jobs catch per item and
  record `stats.errors`, continuing with the rest.
- **Submission checks and email outbox (Part 08):** web `POST /api/submissions`
  only inserts a `pending` row with `check_state='queued'`; it never calls GitHub and
  never sends email. `check-submissions` is the single GitHub fact fetch per
  submission and is idempotent: only `queued` (or stale `checking`) rows are
  claimed, one transaction stores facts/gates plus status/audit/outbox via
  `completeSubmissionCheck`, and reruns skip completed rows. `email_deliveries.key`
  is unique (`submission:<id>:<event>`) and approval/rejection/auto-rejection queue
  with `ON CONFLICT DO NOTHING`, so worker retries and duplicate curator actions
  never duplicate notifications. `send-emails` passes the same key as Resend's
  `Idempotency-Key` and retries up to 5 attempts with capped exponential backoff.
  Without `RESEND_API_KEY` rows stay queued; no email is ever the source of truth.
- **Manual difficulty hint:** curator approval may store
  `manualDifficulty` (`easy|medium|hard`) and `manualDifficultyIssueCount` (1..500,
  default 3) in `repos.discovery_evidence`. `sync-issues` applies the matching
  `MANUAL_DIFFICULTY_RATINGS` (600/1000/2000) to the lowest-numbered first N issues
  as `rating_source='manual'` even when AI is enabled; other issues follow the
  normal AI/heuristic flow.
- **Claim verification, awarding and reversals (Part 07):** `verify-claims`,
  `detect-reversals` and `expire-claims` are idempotent by database constraints:
  `startClaim` freezes rating/points in one transaction; `awardMergedClaim` locks the
  claim row, treats a unique `(user_id, pr_node_id, reason)` conflict as success and
  writes the ledger row plus claim status in one transaction; `expireStaleClaims` is a
  single conditional UPDATE; `reverseAwardForClaim` appends at most one negative `revert`
  row per claim/PR and never mutates the original ledger row. `verify-claims` marks
  `users.claims_checked_at` in `finally` even on per-user failure so rotation advances;
  rate-limit signals are rethrown as `RateLimitedSignal` so the runner can defer the job.
  See `docs/CLAIM_FLOW.md` for qualification, status transitions and the race analysis.
- **Multi-schedule queues:** a job config may use `schedules: [{ cron, key, data }]`
  with distinct pg-boss schedule keys (used by `verify-claims` normal + fast lane);
  single-`cron` configs remain unchanged.
- **Rate limits:** typed `rate_limited`/`secondary_rate_limited` results become an
  internal deferral — the runner enqueues a replacement job with
  `startAfter = resetAt` (singleton-guarded) and records `deferred: true` instead
  of retrying immediately. Direct CLI runs surface the error instead.
- **Quota budget guard:** `schedule-sync` checks the quota guard before anything
  else and enqueues nothing while the first core token's `remaining` is below
  **20% of its limit** (pending outbox rows stay pending). Once the reset window
  passes, the pool snapshot refreshes and scheduling/outbox draining resumes on
  its own. (With multiple tokens the guard reads token 0's snapshot; raise token
  counts rather than lowering the guard.)
- **ETags:** validators live in `http_cache` and are only sent when the repo row
  exists (`sync-repo` loads the row first; `add-repo` uses a validator-free client
  for a brand-new repo). A 304 counts as `notModifiedHits` in `job_runs.stats`.
- **`job_runs` stats:** `itemsProcessed`, `apiCalls`, `notModifiedHits`,
  `errors[]`, `durationMs`, plus job-specific keys (`truncated`, `quotaGuard`,
  `deferred`, `closed`, `outboxProcessed`, `outboxEnqueued`, `skippedNotEligible`,
  `skippedRemoved`, …). Logs are pino JSON with a per-job correlation id
  (the pg-boss job id). Tokens and URLs are never logged.

## Admin: failed jobs

Authoritative, portable source is `job_runs`:

```sql
SELECT name, started_at, finished_at, stats
FROM job_runs
WHERE status = 'failed'
ORDER BY started_at DESC
LIMIT 50;
```

pg-boss retains failed jobs (and dead-letter copies) in its own schema:

```sql
SELECT name, data, retry_count, output, created_on, started_on, completed_on
FROM pgboss.job
WHERE state = 'failed'
ORDER BY created_on DESC
LIMIT 50;
```

## GitHub quota math (500 repos, full refresh)

Per repo, steady state (summary already curated, CODEOWNERS found on 2nd try average):

| Step | Calls | Bucket |
| --- | --- | --- |
| `getRepo` | 1 (304 often: call made, 0 quota) | core |
| contributors (top 10) | 1 page | core |
| maintainer files | 1–4 (assume 2) | core |
| README | 0 steady / 1 first sync | core |
| issues (GraphQL, 50/page, assume ~30 open) | 1 (busy repo ~4) | graphql points |

- Typical steady refresh: ~5 calls/repo → **~2,500 calls for 500 repos** (≈50% of
  one token's 5,000/hour core quota; 304s reduce quota, not the call count).
- First-ever sync: ~6/repo → **~3,000**.
- Worst planned case (4 maintainer probes + 4 issue pages): ~11/repo → **~5,500**,
  i.e. a little over one token-hour; the scheduler staggers this across windows
  and the 20% quota guard pauses enqueueing near exhaustion.
- GraphQL issue pages cost roughly 1–2 points each → ~500–1,000 points per full
  refresh against the separate 5,000 points/hour/user budget.
- Discovery (weekly) is separate: 6 queries × 2 pages = 12 search calls/week,
  paced by the client's 30 requests/minute/token search limiter. Admin-triggered
  `process-discovery-requests` runs use the same 6 × 2 query/page search budget per
  request; only one request can be active at a time.

## Operations caveats

- **Direct endpoint required:** worker startup rejects `DATABASE_URL` hosts
  containing `-pooler` (Neon pooled endpoint) with a URL-free error. pg-boss
  needs the direct connection string; app queries would work through the pooler,
  polling/maintenance would not be reliable.
- **Neon auto-suspend:** pg-boss polling wakes the compute on every poll, which
  fights scale-to-zero. Dev defaults are deliberately long
  (`PGBOSS_POLL_INTERVAL_SECONDS=5`, `PGBOSS_MAINTENANCE_INTERVAL_SECONDS=120`);
  raise them further (or stop the worker) when you want the database to suspend.
  After a cold wake, the first polls may be slow, scheduled occurrences missed
  while suspended are skipped by pg-boss (`missed: skip` default), and retries
  simply land later — no data loss, just latency.
- **Revalidate contract:** `POST /api/revalidate` with
  `Authorization: Bearer REVALIDATE_SECRET` and JSON `{ "tags": ["repo:{repoId}", "home"] }`,
  implemented by `apps/web`; failures stay isolated in the `revalidate-web` job.
- **Review flow and outbox:** candidates discovered by `discover-repos` or the admin
  **Find repos** queue stay pending+hidden until an admin approves them in `/admin`
  (or an operator uses `worker:add-repo` or overrides with a reason). The `/admin`
  section loads the latest request/candidates server-side and polls
  `/api/admin/discovery` while work is active; a queued insert wakes the worker's
  LISTEN listener immediately (the per-minute cron is the fallback). All candidates
  from the latest search render once in the Find repos section with a
  pending/approved/dismissed count; on the **pending** tab the same request's repos
  are excluded from the queue below (`excludeDiscoveryRequestId`) so they are not
  duplicated (approved/dismissed tabs still list them by state). Approval queues the
  durable outbox row drained by the next `schedule-sync` run; `worker:add-repo` runs
  `sync-repo` immediately after promoting/inserting. Archived listed repos move to
  `hidden` but keep `approved` review state; manual re-listing is required.
- **Re-rating:** `pnpm worker:rerate` updates stored ratings only for future
  claims. Rows with rating sources `manual`, `ai` and `calibrated` are skipped;
  `claims` frozen at claim time are never changed. For local dev after a
  heuristic anchor change, clear `http_cache` rows for the local repos (dev-only)
  before resyncing so conditional requests do not return 304 and leave
  `mentioned_files_count` `NULL`. Use `pnpm worker:rate-ai` to fill AI ratings
  for approved+listed repos (or `sync-issues` enqueues it automatically).
- **Maintainer parsing:** CODEOWNERS/MAINTAINERS lines keep individual
  `@login` owners only; org/team entries (`@org/team`) and emails are skipped
  (expanding teams needs a members API call — deferred).
- **Claim polling:** webhooks are unavailable for repositories we do not own, so
  contributor PRs are polled through `verify-claims` with the worker's own tokens
  against public merged PRs only. No user OAuth token is ever available to the worker.
  `detect-reversals` checks merged claims for 60 days; a capped timeline scan reports
  `stats.truncated` and leaves the claim unchanged rather than guessing a reversal.

## Tests

`pnpm --filter @osquest/worker test` — unit tests (AI client/prompt/rater,
CLI args, parsers, pooler guard, due tiers) plus integration tests against a
real Postgres (`TEST_DATABASE_URL` via the `@osquest/db` guard +
`openTestDatabase()`, fake GitHub client and scripted AI client injected, no
network). Integration files run sequentially because they share the test
database. Covered: every job twice-idempotent, rename, delete-after-two-404s,
archived→hidden, 304, truncated/failed issue fetch, rate-limit mid-batch, poison
repo, quota guard, adaptive due selection, snapshot/trending, pg-boss retry
recovery after a transient failure, AI rating provenance/idempotency, stale
legacy AI re-rating with pinned manual/calibrated rows and unchanged claims,
prompt-injection clamping, non-retry of invalid output, retry policy,
configuration-error circuit breaker, budget counting/exhaustion/next-day retry,
dry-run 404 response-body diagnostics/limit, `sync-repo`/`sync-issues` gating on
approved+listed (including `skippedRemoved`/`skippedNotEligible`),
`discover-repos` recording every candidate pending+hidden with evidence/gates
and never resurrecting dismissed/removed rows, `schedule-sync` draining the
outbox in request order and marking ineligible rows processed, rating-state
transitions (`pending`/`rated`/`rating_failed`/`manual_review`, low-confidence
strict threshold, preservation of final source states), and `sync-issues`
enqueueing `rate-ai` once per approved+listed repo. Part 07 coverage
(`src/jobs/claims.integration.test.ts`): three concurrent verifies emit exactly one
ledger row and frozen points survive issue edits, unknown `mergedBy` rejects,
fast-lane selection, burst-farming and reciprocal-pair flags without banning,
`detect-reversals` idempotent negative rows for reverted PRs, reopened issues and
force-closed PRs with per-item error isolation, `expire-claims` boundary/idempotency,
per-user failure continuation, and rate-limit signal bubbling; `src/schedule.test.ts`
covers multi-schedule registration and payload validation. Part 08 coverage
(`src/jobs/submissions.integration.test.ts`): `check-submissions` stores facts/gates,
auto-rejects with specific reasons, skips already-completed rows and isolates per-item
errors; `send-emails` posts Resend requests with stable `Idempotency-Key`, retries with
backoff, marks sent once, and leaves rows queued without `RESEND_API_KEY`. Part 09
coverage (`src/jobs/evaluate-decorations.integration.test.ts`): single-user and
nightly-batch evaluation, catalog sync, badge notifications and optional emails only for
newly inserted rows, rerun idempotency, reversals never revoking permanent decorations,
missing-user handling, unknown-key isolation and payload bounds. Admin discovery
coverage (`src/jobs/discovery-requests.integration.test.ts`): queued request claim and
completion stores only passing, unknown candidates up to `result_limit` with evidence
and items, requeues on rate limits and shutdown aborts, fails only the failing request
with scrubbed error/stats, expires stale `running` requests, and reruns are idempotent;
DB `discovery.integration.test.ts` covers single-active/reuse, claim locking, status
transitions, constraints and grants, and migration `0011` applies on empty and previous
schemas. `apps/web` tests cover the discovery HTTP boundary/route, pagination-free latest
read, pure client parsers/messages/markup states, and the admin page's discovery section.
Immediate discovery wake-up (`src/discovery-notify.test.ts` +
`src/discovery-notify.integration.test.ts`): payload UUID validation, per-request
singleton throttle options, pg-boss enqueue call, notification channel/payload filtering,
safe error-code logging, capped reconnect backoff after connect/live errors, stop
cancellation, and a real-Postgres LISTEN that wakes on a queued insert but not on a
requeue. Migration `0012_repo_discovery_notify.sql` adds the AFTER INSERT trigger,
function grants and upgrade path (covered by DB migration/discovery tests);
`listReviewQueue` integration tests cover `excludeDiscoveryRequestId`.
