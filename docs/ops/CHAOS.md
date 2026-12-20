# Chaos drills

Part 10 requires three drills run at least once and recorded here: GitHub down,
database restart during a job, and worker killed during `verify-claims`. The
goal is to prove failure is contained, idempotent and observable — never to
lose ledger rows or double-award points.

Run drills on staging (or a local throwaway database), never production. Keep
the worker log, `job_runs` rows, `/healthz` output and `point_events` count
before/after in the incident note. Do not print tokens or connection strings.

## Safety rules

- Snapshot/record counts before: `point_events` total, `claims` by status,
  newest `job_runs` ids.
- One drill at a time; stop if unrelated production alerts fire.
- Restore/pause only the drill environment. Never run destructive SQL against
  the ledger.
- After each drill, verify the next scheduled tick completes and `/healthz`
  returns `{ ok: true }`.

## Drill 1 — GitHub down {#github-down}

**Fault:** GitHub API unavailable during ingestion/verification (simulate with
network failure to `api.github.com`, a 5xx response, or an invalid/revoked
token; do not use a real production token).

**Expected behavior (from code):**

- `fetch` network errors and non-rate-limit GitHub errors become
  `GitHubCallError`; `verify-claims` catches them per user, appends an entry to
  `job_runs.stats.errors`, still updates `claims_checked_at` so the next tick
  advances fairly, and continues the batch. The job finishes with errors
  recorded; no ledger rows are written for failed verifications.
- Primary/secondary rate limits throw `RateLimitedSignal`; the runner catches
  it, defers the job until reset (or fails if deferral is unavailable), records
  `deferred: true`/`resetAt` in `job_runs.stats`, and logs
  `rate limited; job deferred until reset`.
- `schedule-sync` stops scheduling new sync work below 20% remaining quota.
- No retry storm: pg-boss queue config uses exponential backoff and retry
  limits; each job run is idempotent through unique constraints and
  `ON CONFLICT DO NOTHING`.

**Procedure:**

1. Pick a staging worker; record baseline counts.
2. Block egress to `api.github.com` (host firewall/network policy) or set a
   deliberately invalid token in staging secrets and redeploy.
3. Trigger `verify-claims` (or wait for the next 2-minute fast-lane tick) and a
   `sync-issues` job; observe logs, `job_runs.stats.errors`, `/healthz`.
4. Restore connectivity/token, wait one tick, confirm verification succeeds and
   no duplicate `point_events` exist.

**Result (2026-12-20):** local live drill **not executed** — this environment has
no staging GitHub secrets/blocked-egress setup, and running the worker with
placeholder tokens would hit the real `api.github.com`. Behaviour is covered by
automated tests: `apps/worker/src/jobs/claims.integration.test.ts` ("records
per-user failures and continues with the rest of the batch", "bubbles
rate-limit signals so the runner can defer the job") and rate-limit/quota unit
tests. Run the full blocked-egress drill on staging before launch; see drill
log.

## Drill 2 — Database restart during a job {#db-restart}

**Fault:** restart Postgres while the worker is processing a job (local:
`docker restart osquest-postgres`; staging: Neon restart/maintenance or a
controlled failover).

**Expected behavior:**

- In-flight DB queries fail; the job run records a failed/short error (no
  partial ledger write because award writes are transactional); pg-boss
  connection retries; `/healthz` returns 503 `{ ok: false, db: "error" }` while
  the DB is unreachable, then recovers to 200 when reachable.
- Worker startup check uses a 5s timeout and exits non-zero with a whitelisted
  reason if the DB is down at boot; when the DB returns, restarting/retrying
  worker logs `database reachable` and `worker ready`.
- After reconnect, the next tick retries the job; idempotency prevents
  duplicate ledger rows and duplicate emails/notifications.

**Procedure:**

1. Start the worker on staging/local with the normal schedule.
2. While a `verify-claims` or `sync-issues` run is in progress, restart the
   database container/host.
3. Poll `/healthz` and logs; wait for recovery; inspect `job_runs` and
   `point_events` count.
4. Confirm no stuck `active` pg-boss jobs remain after `expireInSeconds`.

**Result (2026-12-20 local, executed):** worker running `--only=revalidate-web`
against the local restored drill database; Docker Postgres 16 restarted
(`docker restart osquest-postgres`, 1.6-2.1 s) while the worker was idle. First
run **failed**: the process exited with unhandled `error` events on the Drizzle
pg Pool and pg-boss Pools (`57P01 terminating connection due to administrator
command`), so `/healthz` was unreachable. Fix: `createDb` always attaches a pool
error listener and reports only whitelisted error codes; worker `main` attaches
`boss.on("error")`. Re-run after fix: worker stayed alive, logged
`database pool client error`/`pg-boss pool error` with `code: "57P01"` only,
recovered to `/healthz` `{ ok: true }` ~2.1 s after restart, and exited cleanly
on kill. No 503 sample was observed because Docker's restart completed before
the next 500 ms poll; an in-flight job during the DB outage was not exercised
locally (staging follow-up).

## Drill 3 — Worker killed during verify-claims {#worker-kill}

**Fault:** `SIGKILL` the worker process (or `kubectl delete pod --grace-period=0`
/ `fly machine stop --force`) after it starts a `verify-claims` batch.

**Expected behavior:**

- SIGTERM (`graceful`) stops accepting work, aborts the shared signal, waits up
  to 30s for pg-boss stop, closes the pool, exits. A hard SIGKILL leaves the
  pg-boss job in `active` until its expiry (900s default, 1800s for
  `verify-claims`) and then pg-boss retries it.
- Any award transaction that committed before the kill remains exactly once; an
  uncommitted transaction rolls back. Re-running `verify-claims` sees existing
  `merged` claims/`merged_pr` events and returns `already_awarded`; notifications
  and emails dedupe by key.
- `WorkerSilent`/`JobFailures` alerts fire if the job is not retried, and the
  runbook tells on-call to check queue state and let retry/dead-letter handle
  it.

**Procedure:**

1. Seed a test user/claim or use an existing active claim that matches a PR.
2. Start the worker (`pnpm dev:worker` or `WORKER_ONLY_JOBS=verify-claims`),
   note job id/correlation id.
3. Kill the process with `SIGKILL` during the batch; restart the worker.
4. Wait for the retry/next fast-lane tick; compare ledger rows and claim status
   with the baseline; confirm one award only.
5. Also test graceful `SIGTERM` and confirm logs `shutting down` and exit 0.

**Result (2026-12-20):** local live SIGKILL drill **not executed** - it requires
a qualifying active claim/merged PR and GitHub API access not available in this
environment. Automated coverage: `apps/worker/src/jobs/claims.integration.test.ts`
("awards once across three concurrent verifies and keeps frozen points after
issue edits") and `apps/worker/src/runner.test.ts` (failure reporting never
masks original errors). Run the SIGKILL + pg-boss retry drill on staging and
record the job expiry/retry timing below.

## Drill log

| Date | Drill | Environment | Outcome | Ledger/claim delta | Follow-up |
| --- | --- | --- | --- | --- | --- |
| 2026-12-20 | GitHub down | Local tests only (no staging tokens/egress block) | Automated failure-isolation/rate-limit tests exist; live drill not run | none (test DB) | Run blocked-egress drill on staging. |
| 2026-12-20 | DB restart | Local Docker Postgres + worker (`--only=revalidate-web`) | First run crashed on unhandled pool error; after fix worker survived, logged safe `57P01` codes, `/healthz` ok ~2.1 s after restart | 0 (idle worker; no job in flight) | Add staging restart during active job. |
| 2026-12-20 | Worker SIGKILL during verify-claims | Not executed locally | Requires real claim/PR + GitHub; concurrency/idempotency covered by integration tests | none | Run on staging and record retry timing. |

### Observed behavior / follow-ups

- **DB restart finding (fixed in this change):** unhandled `error` events from
  the pg Pool (`createDb`) and pg-boss Pools terminated the worker on `57P01`.
  Fix: `packages/db/src/client.ts` always attaches an error listener and extracts
  only whitelisted Postgres error codes (`safeDatabaseErrorCode`); `apps/worker/src/main.ts`
  attaches `boss.on("error", ...)` and logs `{ code }` only. Regression tests:
  `packages/db/src/client.test.ts`. Re-run scenario kept process alive and
  `/healthz` returned 200; logs contained only `57P01`, no connection
  parameters/secrets.
- Alerts: `WorkerSilent`/`JobFailures`/`WorkerDown` were not configured in a
  monitoring provider locally, so alert firing was not observed; thresholds are
  documented in `RUNBOOKS.md` and require provider setup (owner).
- No duplicate ledger rows were possible in the executed local DB-restart drill
  because no job was in flight and the ledger was not written; verify idempotency
  during the staging in-flight drills.
- Graceful `SIGTERM` log/exit behavior was not verifiable on Windows
  (`taskkill`/Node signal limitations); confirm on the Linux staging worker.
