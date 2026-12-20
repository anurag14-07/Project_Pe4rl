# Runbooks

Every alert name below must exist in the monitoring provider (Vercel, Neon,
Fly/Railway, Resend, GitHub Actions, or the uptime monitor). If an alert fires
without a matching entry here, add the entry in the same change that creates
the alert. Thresholds are starting points; tune after two weeks of real data.

## Alert → runbook map

| Alert | Threshold (starting point) | Runbook |
| --- | --- | --- |
| `WebDown` | `GET https://<site>/` non-200 or timeout for 2 consecutive 1-min checks | [WebDown](#webdown) |
| `WebErrorRateHigh` | 5xx rate > 1% for 5 min (Vercel/Sentry) | [WebErrorRateHigh](#weberrorratehigh) |
| `WebLatencyHigh` | p95 > 800 ms for 10 min on uncached routes (Vercel analytics) | [WebLatencyHigh](#weblatencyhigh) |
| `WorkerDown` | `GET https://<worker>/healthz` non-200/timeout for 2 min | [WorkerDown](#workerdown) |
| `WorkerSilent` | No successful `job_runs` row for any scheduled job for 30 min | [WorkerSilent](#workersilent) |
| `QueueBacklog` | Any queue depth (`created + retry + active`) > 200, or total > 500, for 10 min | [QueueBacklog](#queuebacklog) |
| `JobFailures` | > 5 failed `job_runs` in 15 min, or any dead-letter queue depth > 0 | [JobFailures](#jobfailures) |
| `GithubRateLimitLow` | Primary or GraphQL remaining < 10% | [GithubRateLimitLow](#githubratelimitlow) |
| `DbConnectionsHigh` | Connections > 80% of `max_connections` for 5 min | [DbConnectionsHigh](#dbconnectionshigh) |
| `DbCpuHigh` | Compute CPU > 80% for 10 min (Neon) | [DbCpuHigh](#dbcpuhigh) |
| `DbStorageHigh` | Storage > 80% of plan for 15 min | [DbStorageHigh](#dbstoragehigh) |
| `EmailDeliveryFailures` | > 10 failed/stuck `email_deliveries` rows in 30 min, or Resend bounce rate > 5% | [EmailDeliveryFailures](#emaildeliveryfailures) |
| `BackupMissing` | No successful backup/PITR checkpoint in 26 h (Neon/provider) | [BackupMissing](#backupmissing) |
| `CostThreshold` | 50%, 80% or 100% of monthly budget on any provider | [CostThreshold](#costthreshold) |
| `SecretLeakSuspected` | gitleaks/secret scanning hit, or a secret appears in logs/screenshot/chat | [SecretLeakSuspected](#secretleaksuspected) |
| `AdminCompromiseSuspected` | Unexpected admin action, audit anomaly, or report of account takeover | [AdminCompromiseSuspected](#admincompromisesuspected) |
| `CertificateExpiry` | TLS certificate expires in < 14 days | [CertificateExpiry](#certificateexpiry) |
| `AiBudgetExhausted` | `ai_daily_usage.calls` reaches `AI_DAILY_CALL_BUDGET` before 12:00 UTC | [AiBudgetExhausted](#aibudgetexhausted) |
| `RevalidateFailures` | Worker `revalidate-web` failures > 5 in 15 min | [RevalidateFailures](#revalidatefailures) |

## General incident process

1. Acknowledge the alert and open an incident note with start time (UTC), alert
   name, affected surface and current user impact.
2. Follow the runbook's **first action**. Prefer reversible actions (rollback,
   scale up, pause a queue) over manual data edits.
3. If data may be wrong, stop writes before fixing: pause the worker
   (`fly apps suspend`/Railway scale to 0 or set `WORKER_ONLY_JOBS` to a safe
   job), and if needed put the web app in maintenance. Never hand-edit
   `point_events`, `claims` frozen fields or migrations.
4. Record timeline, commands run, evidence links and follow-up issues. Post a
   short status if users are affected.
5. Close only after the alert is green for 30 min and a regression test or
   monitoring change exists for the cause.

**Break-glass production database access** is allowed only for a confirmed
data-integrity incident, with the owner present, using the migration/owner role
(never the web/worker login role), in a transaction with a written rollback.
Record the exact SQL in the incident note. Prefer a forward migration.

## WebDown {#webdown}

- **Symptom:** Uptime check for `/` fails; users see 5xx/timeout.
- **Likely cause:** bad deploy, missing/invalid env var, database unreachable or
  connection pool exhausted, Vercel outage, DNS/TLS failure.
- **First action:** open the Vercel deployment logs and the latest deployment
  status; check `https://<site>/api/health` (if present) or a static page; check
  Neon status/connections. If the last deploy correlates, roll back to the
  previous Vercel deployment (see DEPLOY.md rollback) and confirm `/` returns
  200. If env validation failed, fix the variable in the hosting secret store
  and redeploy; never print the value.
- **Escalate:** owner + Vercel/Neon support if the platform is down or rollback
  does not recover within 15 min.

## WebErrorRateHigh {#weberrorratehigh}

- **Symptom:** 5xx above 1%; Sentry/error logs show a repeated error type.
- **Likely cause:** new code path, DB query failure/timeout, rate-limit table
  contention, provider outage, bad cache tag.
- **First action:** filter logs by `requestId`/route and error type (never paste
  full logs with user data). Reproduce the route locally or on staging. If a
  deploy introduced it, roll back. If DB-related, check `DbConnectionsHigh`/
  `DbCpuHigh` and Neon metrics. If a single abusive client, block at the edge.
- **Escalate:** owner; open a regression test/issue for the failing route.

## WebLatencyHigh {#weblatencyhigh}

- **Symptom:** p95 above 800 ms on uncached pages (cached target < 400 ms).
- **Likely cause:** missing cache tag/revalidation, expensive query plan,
  leaderboard matview stale/locked, cold Neon compute, large HTML payload.
- **First action:** compare cached vs uncached routes; check `unstable_cache`
  tags and `revalidateTag` calls; run `EXPLAIN (ANALYZE, BUFFERS)` for the slow
  query on the test database; check Neon CPU/connections. If a matview refresh
  is blocking reads, wait for the worker refresh or pause that job. If cold
  compute, enable Neon autoscaling/minimum compute per budget.
- **Escalate:** owner; record the query plan and fix in a follow-up migration/
  index if needed.

## WorkerDown {#workerdown}

- **Symptom:** `/healthz` non-200 or unreachable; jobs stop running.
- **Likely cause:** crash loop (bad env, DB unreachable, missing table), deploy
  failure, provider restart, OOM, health port mismatch.
- **First action:** read the worker logs for the startup reason (env validation
  names the variable, DB check gives a whitelisted reason). Verify
  `DATABASE_URL` uses the **direct** (non-pooler) host and that the worker login
  role exists. Restart the machine/app. If a bad deploy, roll back. Confirm
  `/healthz` returns `{ ok: true }` and a scheduled job writes `job_runs`.
- **Escalate:** owner + Fly/Railway support if the platform cannot start the
  machine.

## WorkerSilent {#workersilent}

- **Symptom:** `/healthz` may be up, but no successful scheduled `job_runs` for
  30 min (e.g. `schedule-sync`, `verify-claims`, `check-submissions`,
  `send-emails`).
- **Likely cause:** pg-boss schedules not registered, worker started with
  `WORKER_ONLY_JOBS` excluding the job, queue paused, DB clock/timezone issue,
  every job failing, worker loop stuck.
- **First action:** check the worker log line listing selected jobs and
  `worker ready`; query `SELECT name, max(finished_at) FROM job_runs GROUP BY
  name ORDER BY 2;` and `SELECT name, state, count(*) FROM pgboss.job GROUP BY
  1,2;`. If `WORKER_ONLY_JOBS` is wrong, fix env and redeploy. If jobs are
  failing, use `JobFailures`. If the queue is paused, resume it.
- **Escalate:** owner; if pg-boss state is corrupt, stop the worker and follow
  the pg-boss maintenance runbook before deleting queue rows.

## QueueBacklog {#queuebacklog}

- **Symptom:** queue depth above threshold for 10 min; claims/submissions feel
  slow to update.
- **Likely cause:** GitHub rate limiting/outage, a slow job, worker concurrency
  too low, one poison payload retrying, DB slowness.
- **First action:** identify the queue with the highest depth and its state
  (`created`/`retry`/`active`). Check worker logs for rate limits and repeated
  errors. If GitHub is limiting, wait for reset and let the quota guard work; if
  one payload is poison, inspect `job_runs.stats` and dead-letter it. Scale
  worker concurrency only within GitHub quota. Never delete active jobs.
- **Escalate:** owner; if backlog > 24 h or ledger verification is delayed,
  post a status note.

## JobFailures {#jobfailures}

- **Symptom:** failed `job_runs` spike or dead-letter queue non-empty.
- **Likely cause:** GitHub schema change/outage, invalid payload, DB constraint
  regression, expired token, AI/Resend outage.
- **First action:** read `job_runs.stats.errors` (job name + payload id only;
  never secrets), identify the category (`http_401`, `network`, `invalid_json`,
  `budget`, etc.). Re-run a single job with `pnpm worker:run-job <job>` or
  `--only=<job>` after fixing. For a poison payload, move it to dead-letter and
  record why. If a deploy caused it, roll back.
- **Escalate:** owner; add a regression test/fixture for schema changes.

## GithubRateLimitLow {#githubratelimitlow}

- **Symptom:** primary or GraphQL remaining < 10%; sync/verify jobs slow or
  failing with 403/429.
- **Likely cause:** too many repos/tokens, hot sync interval too aggressive,
  ETag cache misses, a retry storm, token revoked/under-scoped.
- **First action:** check the worker log for remaining/reset; confirm
  `schedule-sync` is honoring the 20% quota guard; reduce hot sync or pause
  non-critical jobs (`WORKER_ONLY_JOBS=verify-claims,check-submissions,
  send-emails`); verify token pool size and that tokens are valid (never print
  them). Wait for reset; do not add tokens without checking scopes/ownership.
- **Escalate:** owner; if the pool is exhausted for > 1 h, expect delayed
  awards and post a status note.

## DbConnectionsHigh {#dbconnectionshigh}

- **Symptom:** connections > 80% of `max_connections` for 5 min; web requests
  may time out.
- **Likely cause:** serverless web instances each opening a pool against the
  direct host instead of the pooler, leaked clients, worker pool too large,
  long transactions, load spike.
- **First action:** verify web uses the **pooled** Neon URL and worker uses the
  **direct** URL; check `pg_stat_activity` grouped by application/state; kill
  only idle-in-transaction sessions older than 5 min after confirming they are
  not migrations; reduce worker/web pool sizes; scale the DB plan if sustained.
- **Escalate:** owner + Neon support if connections cannot be reduced.

## DbCpuHigh {#dbcpuhigh}

- **Symptom:** compute CPU > 80% for 10 min; latency rises.
- **Likely cause:** missing index/expensive query, matview refresh, load spike,
  autovacuum, runaway worker job.
- **First action:** check Neon query insights for the top query; compare with
  `docs/SCHEMA.md` plans; pause non-critical worker jobs; if a matview refresh
  is the cause, wait or refresh during low traffic; add an index in a forward
  migration if the plan shows a sequential scan. Enable autoscaling within the
  cost budget.
- **Escalate:** owner; record the plan and cost impact.

## DbStorageHigh {#dbstoragehigh}

- **Symptom:** storage > 80% of plan.
- **Likely cause:** job/email/audit growth, `http_cache`/`job_runs` retention,
  bloat from updates, backups.
- **First action:** check table sizes (`pg_total_relation_size`); prune expired
  `http_cache`, old `job_runs`/`email_deliveries` per documented retention
  (never delete ledger/claims/audit); run `VACUUM (ANALYZE)` on bloated tables;
  increase plan or retention policy. Take a backup before bulk deletes.
- **Escalate:** owner; if near 100%, pause non-essential jobs and add storage.

## EmailDeliveryFailures {#emaildeliveryfailures}

- **Symptom:** failed/stuck `email_deliveries` rows or Resend bounce/complaint
  alert.
- **Likely cause:** invalid Resend key, unverified sender/domain, recipient
  bounce, rate limit, provider outage, template too large.
- **First action:** check the worker `send-emails` logs and
  `email_deliveries.last_error` (no secrets); verify `EMAIL_FROM` uses a
  verified domain and `RESEND_API_KEY` is valid; inspect Resend dashboard for
  bounces/complaints; fix the address or suppress it; let retries continue.
  Email is notification-only — never block submissions/awards on it.
- **Escalate:** owner + Resend support; update privacy/terms if the provider
  changes.

## BackupMissing {#backupmissing}

- **Symptom:** no successful backup/PITR checkpoint in 26 h.
- **Likely cause:** provider incident, retention/billing issue, disabled PITR,
  expired credentials.
- **First action:** check the Neon dashboard backup/PITR status and billing;
  trigger a manual logical dump if possible (`pg_dump` with the migration role
  to an encrypted bucket); do not run destructive migrations until backups are
  restored. Follow `docs/ops/BACKUPS.md`.
- **Escalate:** owner + Neon support immediately; treat as a data-loss risk.

## CostThreshold {#costthreshold}

- **Symptom:** 50/80/100% of monthly budget on Vercel, Neon, Fly/Railway,
  Resend or AI provider.
- **Likely cause:** traffic spike/bot, runaway worker/AI calls, storage growth,
  forgotten preview deployments.
- **First action:** identify the provider and top cost driver; add edge rate
  limits/block abusive IPs; pause non-essential worker jobs; lower AI budget;
  delete stale preview deployments/branches; scale down non-production. Do not
  disable backups or security alerts to save cost.
- **Escalate:** owner; decide on plan change or feature pause.

## SecretLeakSuspected {#secretleaksuspected}

- **Symptom:** gitleaks/secret scanning hit, secret in logs/screenshot/chat, or
  unexpected provider usage.
- **Likely cause:** committed `.env`, logged token, pasted credential, compromised
  laptop/CI.
- **First action:** **rotate the secret immediately** in the provider (GitHub
  token, Resend key, AI key, `AUTH_SECRET`, `REVALIDATE_SECRET`, DB password,
  `SENTRY_DSN`), update hosting secret stores, redeploy, revoke old sessions if
  `AUTH_SECRET` rotated. Remove the secret from git history only after rotation
  (force-push is a last resort; coordinate). Check provider audit logs for
  misuse. Never paste the secret into the incident note.
- **Escalate:** owner + provider security/support; notify users if PII was
  exposed.

## AdminCompromiseSuspected {#admincompromisesuspected}

- **Symptom:** unexpected repo approval/dismissal, role change, ban, or a report
  of admin account takeover.
- **Likely cause:** stolen GitHub session/token, malicious allow-listed account,
  phishing.
- **First action:** remove the account from `ADMIN_GITHUB_IDS` and redeploy;
  demote the stored role and ban the user via a documented SQL transaction
  (audit it), revoke GitHub sessions/tokens at GitHub, review `audit_log` and
  `repo.review_*` entries, revert unauthorized publications, rotate
  `AUTH_SECRET` if sessions may be stolen.
- **Escalate:** owner immediately; preserve logs/audit rows; consider law
  enforcement/user notification if data was accessed.

## CertificateExpiry {#certificateexpiry}

- **Symptom:** TLS certificate expires in < 14 days or browsers warn.
- **Likely cause:** custom domain/DNS not managed by the host, failed renewal.
- **First action:** check Vercel/Fly domain settings and DNS; renew/reissue the
  certificate; verify `https://<site>/` and HSTS after renewal. Do not disable
  HSTS to work around it.
- **Escalate:** owner + DNS/hosting support.

## AiBudgetExhausted {#aibudgetexhausted}

- **Symptom:** `ai_daily_usage.calls` hits `AI_DAILY_CALL_BUDGET` before noon UTC;
  `rate-ai` stops with `budgetExhausted`.
- **Likely cause:** new repo/issue volume, retry storm, misconfigured provider
  (e.g. 404 retries), budget too low.
- **First action:** inspect `rate-ai` `job_runs.stats.errorCategories` and
  `circuitBreakerCategory`; fix configuration errors first (they waste calls);
  temporarily disable AI (`AI_RATING_ENABLED=false`, unset AI config) so
  heuristic/label ratings and provisional grace continue; raise budget only
  after confirming per-call cost. Claims stay gated by rating state/grace.
- **Escalate:** owner; update cost alert and provider budget.

## RevalidateFailures {#revalidatefailures}

- **Symptom:** worker `revalidate-web` failures; pages show stale data.
- **Likely cause:** `REVALIDATE_SECRET` mismatch, web down, rate limit, tag
  payload too large, network/DNS.
- **First action:** compare `REVALIDATE_SECRET` in web/worker secret stores
  (never print it); confirm `/api/revalidate` is reachable and returns 401 only
  for wrong secrets; check the worker log for status codes; the next successful
  job/scheduled refresh will catch up. If needed, trigger a targeted
  revalidation manually with the secret via a secure shell (do not paste the
  secret into chat).
- **Escalate:** owner; if stale data affects awards/publication, post a status.

## Routine operations

### Deploy and rollback

See `docs/ops/DEPLOY.md`. Rollback is a redeploy of the previous immutable
Vercel/Fly/Railway release; migrations are forward-only and must be backward
compatible (expand, then contract).

### Backup and restore

See `docs/ops/BACKUPS.md`. Never test a restore against production. Restore into
a fresh database/branch, run migrations only if the dump predates them, boot web
and worker against it, then destroy the restored branch.

### Account deletion/export requests

The user can self-serve at `/settings/account` (export/delete). For a support
request, verify ownership through the signed-in GitHub account; never delete
rows manually. Deletion tombstones `users`, keeps ledger/claims/submissions and
removes sessions/OAuth links/notifications/queued email. Export is JSON via
`GET /api/account/export`.

### Dependency and secret hygiene

- Review Dependabot PRs weekly; run `pnpm audit --audit-level high` and
  `pnpm test`.
- gitleaks runs in CI; enable GitHub secret scanning/push protection.
- Rotate `AUTH_SECRET` only with a planned sign-out of all users; rotate
  `REVALIDATE_SECRET` in web and worker together.
