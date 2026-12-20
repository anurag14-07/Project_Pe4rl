# Load test

Goal: 200 concurrent visitors browsing the public, read-only surfaces, with p95
under **400 ms for cached pages** and **800 ms for uncached pages**. The test
must not sign in, claim, submit or call GitHub; it exercises only Postgres-backed
server rendering and cache behavior.

## Scenario

`docs/ops/loadtest/k6-public.js`:

- 200 constant VUs for 5 minutes after a 30-second ramp, `sleep(1)` think time.
- Endpoints: `/`, `/repos`, `/issues`, `/leaderboard`, one repo page,
  `/privacy`, `/terms`.
- Tags each request with `page:<name>` so thresholds are per surface.
- Uses a cache-busting query on a small fraction of requests to measure the
  uncached path (`/repos?cursor=loadtest-<vu>-<iter>` is an invalid cursor and
  returns the first page; it still exercises the DB/cache path).
- Fails the run if `http_req_failed > 1%` or p95 exceeds the thresholds.

## How to run

Against staging (recommended; never run a load test against production without
owner approval and a scheduled window):

```bash
k6 run -e BASE_URL=https://staging.<domain> \
  -e REPO_OWNER=<owner> -e REPO_NAME=<repo> \
  docs/ops/loadtest/k6-public.js
```

If k6 is not installed, use Docker:

```bash
docker run --rm -i -e BASE_URL=http://host.docker.internal:3100 \
  -e REPO_OWNER=<owner> -e REPO_NAME=<repo> \
  grafana/k6 run - < docs/ops/loadtest/k6-public.js
```

Collect during the run:

- k6 summary (`http_req_duration` p50/p95/p99 per `page`, `http_req_failed`,
  iterations, VUs).
- Neon metrics: CPU %, active connections, storage, slow queries.
- Vercel analytics: function duration, cache hit ratio, 5xx rate.
- Worker `job_runs` and queue depth (the worker should be idle for this test).
- `EXPLAIN (ANALYZE, BUFFERS)` for the repo catalog, issue list, repo page and
  leaderboard queries on a production-like dataset.

## Results

| Date | Environment | Dataset | VUs | p95 home | p95 /repos | p95 repo page | p95 /leaderboard | p95 uncached | Error rate | DB CPU |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 2026-12-20 | Local Docker + `next start` | Seed (15 repos, 20 users) | 200 planned | pending | pending | pending | pending | pending | pending | pending |

**Status:** the k6 binary and hosted staging URL are not available in this
checkout, so the 200-VU run has not been executed here. A local restore/DB
drill (`docs/ops/BACKUPS.md`, `docs/ops/CHAOS.md`) confirmed the seeded app boots
and serves pages, but it does not measure load. The scenario and thresholds are
committed; run them on staging and replace `pending` with the measured values.

Local environment notes:

- Docker Postgres `osquest-postgres` (postgres:16-alpine) is available.
- Node 24 and pnpm 12 are available.
- `k6`, `fly`, `vercel` and `railway` CLIs are not installed; use Docker or
  install k6.
- The seed has 15 repos and 20 users, not 100 repos. Query plans at this size
  are not representative of production; seed a production-like branch or use
  the staging dataset.

## Known bottlenecks and fixes (verify with results)

These are the top three risks found by reading the query/cache paths. Each fix
is already in the repository where noted; the load test should confirm the
effect.

1. **Serverless connection storms / cold Neon compute.**
   - Risk: each web instance opens a pool; using the direct host or a large pool
     exhausts `max_connections`; Neon scale-to-zero adds first-query latency.
   - Fix: web uses the **pooled** Neon URL (`-pooler`), `createDb` defaults to
     `max: 10` with a 10s connection timeout, worker uses the direct URL with
     `max: 10`; set a Neon minimum compute/autoscaling floor for launch day and
     monitor `DbConnectionsHigh`/`DbCpuHigh`. Re-run the load test after any
     pool-size change.

2. **Leaderboard matview reads and refresh contention.**
   - Risk: `/leaderboard` computes `ROW_NUMBER()` over the matview; a concurrent
     `REFRESH MATERIALIZED VIEW CONCURRENTLY` (every 5 minutes) can add I/O and
     lock waits.
   - Fix: reads are keyset-paginated and served from `leaderboard_all_time`,
     `leaderboard_monthly`, `leaderboard_language`; the page is cached with the
     `leaderboard` tag for 60s. The worker refreshes the three views every 5
     minutes; if refresh contention appears, move refresh off peak or stagger
     the views, and keep the unique indexes required by `CONCURRENTLY`. Verify
     the plan uses the matview indexes, not a seq scan.

3. **Repo catalog / issue list query plans on a large catalog.**
   - Risk: filters (language, label, rating band, search) can fall back to
     sequential scans; `ILIKE '%q%'` search is the usual culprit.
   - Fix: catalog and issue queries are keyset-paginated with indexes documented
     in `docs/SCHEMA.md`; search is bounded to 200 chars and uses the trigram/
     search index where available. Use `pnpm db:explain` (test DB only) and
     `EXPLAIN (ANALYZE, BUFFERS)` on the staging dataset; add a forward
     migration/index if the plan shows a seq scan. Keep page sizes at 24
     (repos) and 30 (issues).

Additional checks: cached HTML must not include user-specific data (the
leaderboard "jump to me" uses `/api/leaderboard/me` with `no-store`); verify
cache hit ratio and that `revalidateTag` invalidates home/repo/issues tags after
worker/admin changes.

## Pass/fail

- Pass: p95 ≤ 400 ms on cached `/`, `/repos`, repo page and `/leaderboard`;
  p95 ≤ 800 ms on the uncached path; error rate ≤ 1%; no DB connection errors;
  DB CPU stays below 80% with headroom for the worker.
- Miss: record the exact percentile, query plan and provider metric, then either
  fix and re-run or document an accepted risk with owner and date. Do not mark
  the launch checklist complete while a threshold is missed without a written
  plan.
