# Deployment guide

Target topology:

| Runtime | Provider | Notes |
| --- | --- | --- |
| `apps/web` | Vercel (Next.js App Router) | Serverless/Node runtime, pooled Postgres URL, no GitHub tokens. |
| `apps/worker` | Fly.io or Railway (long-running Node) | Direct Postgres URL, one process, health server on `/healthz`, GitHub/Resend/AI credentials. |
| PostgreSQL | Neon (or Supabase) | Pooled URL for web, direct URL for worker/migrations, PITR enabled. |
| Cache/CDN | Vercel edge | Cached pages use `unstable_cache` tags; add edge rate limits in Vercel Firewall/Cloudflare. |
| Email | Resend | Verified sending domain; worker drains `email_deliveries`. |
| Error tracking | Sentry-compatible DSN (optional) | Scrubbed envelopes only; no request headers/bodies/identities. |

Nothing in this document was deployed from this checkout. Provider projects,
domains, secrets, alerts and backups are owner actions.

## Environments

| Environment | Web | Worker | Database | Purpose |
| --- | --- | --- | --- | --- |
| Local | `pnpm dev` (Next dev) | `pnpm dev` (tsx watch) | Docker Postgres `osquest_dev` + `osquest_test` | Development and integration tests. |
| Preview | Vercel Preview per PR | Usually not deployed; optional one-off Fly/Railway app | Neon branch per PR (never production data) | UI review, Playwright smoke, header checks. |
| Staging | Vercel project `osquest-staging` | Fly/Railway `osquest-worker-staging` | Neon branch/project `osquest-staging` with PITR | Migration rehearsal, full E2E, load test, alert drills. |
| Production | Vercel project `osquest` | Fly/Railway `osquest-worker` | Neon production project with PITR | Real users. |

Preview deployments **must not** use production secrets or the production
database. Use a separate GitHub OAuth app (or preview callback URLs), a
preview-only Resend key (or leave worker email disabled), a dedicated read-only
GitHub token if a preview worker is needed, and `SITE_URL` set to the preview
URL. Vercel Preview environment variables must not inherit Production values.

## Environment variable matrix

Values are placeholders. Never commit real values. `AUTH_SECRET`,
`REVALIDATE_SECRET` and database passwords must be at least 32 random
characters (`openssl rand -base64 32`). See `docs/ENV.md` for formats.

| Variable | Preview (web) | Staging (web / worker) | Production (web / worker) |
| --- | --- | --- | --- |
| `DATABASE_URL` | Neon preview branch **pooled** URL | Staging **pooled** (web) / **direct** (worker, migrations) | Production **pooled** (web) / **direct** (worker, migrations) |
| `GITHUB_TOKENS` | not set (no worker) | Dedicated staging token(s), read-only public repos | Production token pool, read-only public repos, rotated quarterly |
| `AUTH_SECRET` | Preview-only random secret | Staging random secret | Production random secret; rotating signs everyone out |
| `AUTH_GITHUB_ID` / `AUTH_GITHUB_SECRET` | Preview OAuth app | Staging OAuth app | Production OAuth app; callback `https://<domain>/api/auth/callback/github` |
| `RESEND_API_KEY` | Preview/test key or unset (web only validates) | Staging key; worker sends only to team inboxes | Production key on a verified domain |
| `EMAIL_FROM` | n/a | `OSQuest Staging <staging@<domain>>` | `OSQuest <notifications@<domain>>` |
| `CURATOR_EMAIL` | n/a | Team inbox | Monitored owner inbox |
| `ADMIN_GITHUB_IDS` | Owner GitHub ID only | Owner + staging reviewer IDs | Owner + trusted admins only |
| `REVALIDATE_SECRET` | Preview random secret | Shared by staging web + worker | Shared by production web + worker |
| `SITE_URL` | `https://<preview-url>` | `https://staging.<domain>` | `https://<domain>` |
| `LOG_LEVEL` | `info` | `info` | `info` (use `debug` only briefly) |
| `SENTRY_DSN` | optional (preview project) | Staging project | Production project |
| `NODE_ENV` | set by Vercel (`production`) | `production` | `production` |
| `AI_RATING_ENABLED` | `false` | `false` unless staging AI is configured | Must match worker AI config (`true` only when `AI_BASE_URL`/`AI_MODEL`/`AI_API_KEY` set) |
| `WORKER_PORT` | n/a | `8081` | `8081` |
| `WORKER_ONLY_JOBS` | n/a | unset (all jobs) | unset (all jobs); use for temporary pauses |
| `PGBOSS_POLL_INTERVAL_SECONDS` | n/a | `5` | `5` |
| `PGBOSS_MAINTENANCE_INTERVAL_SECONDS` | n/a | `120` | `120` |
| `AI_BASE_URL` / `AI_MODEL` / `AI_API_KEY` | n/a | optional staging provider + low budget | optional production provider; set all three together |
| `AI_DAILY_CALL_BUDGET` | n/a | `50` if testing AI | `500` (tune to cost) |

`apps/web` never receives `GITHUB_TOKENS` or AI credentials. `apps/worker`
never receives `AUTH_*`, `ADMIN_GITHUB_IDS` or the web-only Resend key
requirement.

## Database roles and connection URLs

Migration `0010_least_privilege_roles.sql` creates two **NOLOGIN** group roles
and grants the runtime privilege matrix. Do **not** run the app as the database
owner. Create login roles once per database (as the database owner/superuser),
before the first migration that needs ownership transfer:

```sql
-- Run as the database owner in the Neon SQL editor. Replace placeholders with
-- generated passwords stored only in the hosting secret stores.
CREATE ROLE osquest_web NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
CREATE ROLE osquest_worker NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;

CREATE ROLE osquest_migrator LOGIN PASSWORD '<generated>' CREATEROLE;
GRANT osquest_web, osquest_worker TO osquest_migrator; -- ownership transfers in 0010

CREATE ROLE osquest_web_login LOGIN PASSWORD '<generated>' IN ROLE osquest_web;
CREATE ROLE osquest_worker_login LOGIN PASSWORD '<generated>' IN ROLE osquest_worker;

-- Optional but explicit: make each login act as its group role by default.
ALTER ROLE osquest_web_login SET role = osquest_web;
ALTER ROLE osquest_worker_login SET role = osquest_worker;
```

If the group roles already exist (migration 0010 is idempotent), the first two
`CREATE ROLE` statements can be skipped. `osquest_migrator` must be a member of
`osquest_worker` because 0010 transfers the leaderboard materialized views and
the `pgboss` schema to that role; it also needs `CREATEROLE` if 0010 runs before
the group roles exist. `citext` is a trusted extension in Postgres 16, so the
migration role does not need superuser for `CREATE EXTENSION`.

Connection strings:

| Consumer | Host | Role |
| --- | --- | --- |
| Web (Vercel) | Neon **pooled** (`...-pooler...`) | `osquest_web_login` |
| Worker | Neon **direct** (no `-pooler`) | `osquest_worker_login` |
| Migrations / backups | Neon **direct** | `osquest_migrator` |
| pg-boss | Neon **direct** (required; `assertDirectDatabaseUrl` rejects pooler) | `osquest_worker_login` |

Append `?sslmode=require` (and `channel_binding=require` if supported). Never
disable certificate verification. Store each URL only in the matching
provider's secret store. Do not put the migration URL in Vercel.

Least-privilege checks after the first migration:

```sql
-- Expect: web SELECT true, INSERT/UPDATE/DELETE false on point_events.
SELECT has_table_privilege('osquest_web', 'public.point_events', 'SELECT'),
       has_table_privilege('osquest_web', 'public.point_events', 'INSERT'),
       has_table_privilege('osquest_web', 'public.point_events', 'UPDATE'),
       has_table_privilege('osquest_web', 'public.point_events', 'DELETE');

-- Expect: worker SELECT/INSERT true, UPDATE/DELETE false.
SELECT has_table_privilege('osquest_worker', 'public.point_events', 'SELECT'),
       has_table_privilege('osquest_worker', 'public.point_events', 'INSERT'),
       has_table_privilege('osquest_worker', 'public.point_events', 'UPDATE'),
       has_table_privilege('osquest_worker', 'public.point_events', 'DELETE');
```

The same matrix is asserted by
`packages/db/src/migrations.integration.test.ts`.

## First production setup (owner checklist)

1. Create the Neon project in the closest region (Singapore
   `ap-southeast-1` for the reference deployment). Enable PITR and a retention
   window that matches `/privacy` (recommend 7–14 days). Create the production
   database and run the role SQL above.
2. Create the GitHub OAuth app. Homepage `https://<domain>`, callback
   `https://<domain>/api/auth/callback/github`. Scope is `read:user` only.
3. Create Vercel project pointing at `apps/web` with the repository root
   monorepo settings, Node 24. Add production env vars from the matrix. Add the
   domain and verify HTTPS.
4. Create the Fly/Railway worker service with the Dockerfile/build command
   `pnpm --filter @osquest/worker build` and start
   `node apps/worker/dist/index.js`, health check `GET /healthz` on port 8081.
   Add worker env vars (direct DB URL, tokens, Resend, AI, Sentry).
5. Create a Resend account/domain, verify SPF/DKIM/DMARC, set
   `EMAIL_FROM`/`CURATOR_EMAIL`, and configure bounce/complaint alerts.
6. Create Sentry-compatible projects and set `SENTRY_DSN` for web and worker.
7. Create provider alerts from `docs/ops/RUNBOOKS.md` (uptime, 5xx, latency,
   worker health/silence, queue depth, job failures, GitHub quota, DB
   connections/CPU/storage, email failures, backup missing, cost, certificate).
8. Run migrations from CI/CD or a secure shell with the migrator URL, then seed
   the curated catalog (`pnpm db:seed` is local/dev only; production catalog is
   added through reviewed submissions/admin approval or `worker:add-repo`).
9. Deploy the worker, then web. Confirm `/healthz`, `/`, `/repos`,
   `/leaderboard`, `/privacy`, `/terms`, `/sitemap/repos.xml`, `/sitemap/issues.xml`, `/robots.txt` and a
   signed-in claim/submission in a clean browser.

## Migrations

- Migrations are committed SQL in `packages/db/drizzle` and applied with
  `pnpm db:migrate` (`drizzle-kit migrate`) against the **direct** migrator URL.
- Every migration must be backward compatible with the previous app version:
  expand first (add nullable columns/tables/indexes, backfill), deploy the new
  app, then contract in a later migration. Never edit a deployed migration.
- Run migrations **before** the new app version receives traffic. The migration
  job must finish successfully or the deploy stops.
- Run on staging first with a production-like snapshot/branch. Test both an
  empty database and an upgrade from the previous schema (the integration test
  covers both).
- `0010_least_privilege_roles.sql` is idempotent and must run with a role that
  can create roles (if the groups do not exist) and transfer matview/schema
  ownership. The deploy role is `osquest_migrator`, never the runtime roles.
- Rollback is forward-only: write a compensating migration. Restore from PITR
  only for data corruption/loss, and follow `docs/ops/BACKUPS.md`.

## CI/CD

`.github/workflows/ci.yml` runs on every push/PR: gitleaks, frozen install,
`pnpm audit --audit-level high`, typecheck, lint, tests against a Postgres
service, and core coverage. It has read-only repository permissions.

Recommended promotion pipeline (implement with provider integrations or a
`deploy.yml` workflow):

1. **PR:** CI + Vercel preview + Playwright smoke against the preview.
2. **Merge to `main`:** CI passes.
3. **Migrate staging:** run `pnpm db:migrate` with the staging migrator URL
   (direct host). Stop on failure.
4. **Deploy staging:** Vercel staging project + Fly/Railway staging worker.
5. **Staging smoke:** Playwright smoke/account/privacy/claim tests against the
   staging URL; check security headers and `/healthz`.
6. **Promote production:** require a manual approval (GitHub Environment
   `production` with required reviewers). Then migrate production, deploy
   worker, deploy web, run production smoke.
7. **Record:** deployment id, migration tag, commit SHA and smoke result in the
   release note.

If a deploy workflow is added, gate it behind repository/environment secrets and
`if: vars.ENABLE_DEPLOY == 'true'` so forks and unconfigured clones do not
attempt provider calls.

### Rollback (one command per provider)

- **Vercel:** `vercel rollback <deployment-url>` (or Dashboard → Deployments →
  previous → Promote to Production). The previous immutable deployment is the
  rollback target.
- **Fly:** `fly releases` then `fly deploy --image <previous-image>` (or
  `fly releases rollback` where supported).
- **Railway:** Dashboard → Deployments → previous successful deployment →
  Redeploy.
- **Database:** do not roll back a migration by editing it. Deploy the previous
  app (backward-compatible schema) or write a compensating migration. Restore
  PITR only for corruption/loss.

After rollback: confirm `/`, `/healthz`, a signed-in page and a job run; keep the
failed release artifacts for the incident note.

## Preview deployments

- Use a Neon **branch** per PR, created from the staging schema (never
  production data). Set `DATABASE_URL` to the branch pooled URL and run
  migrations against the branch direct URL.
- Use preview-only OAuth/Resend/Sentry credentials. Do not use production
  `AUTH_SECRET`/`REVALIDATE_SECRET`.
- Do not run write-capable GitHub jobs in previews. If a preview worker is
  required, use a dedicated read-only token and disable `rate-ai`/email sends.
- Preview URLs are `noindex` by default through Vercel; confirm
  `X-Robots-Tag`/`robots.txt` behavior and never submit preview URLs to search
  engines.

## Observability wiring

- Web request logs: JSON lines from `apps/web/src/proxy.ts` with
  `requestId`, method and path only. Correlate with Vercel access logs for
  status/duration and with Sentry events.
- Worker logs: pino JSON with `service`, `job`, `correlationId`, scrubbed
  fields. `/healthz` returns `{ ok, db, queues }` with depth and last success.
- Error tracking: set `SENTRY_DSN`; envelopes are built by
  `@osquest/core` and contain scrubbed exception summaries and sanitized
  context only. Reporting failures never break a request/job.
- Alerts: create every alert in `docs/ops/RUNBOOKS.md`; alert names must match
  the runbook headings so on-call can jump directly.

## Cost guardrails

- Vercel/Neon/Fly/Railway/Resend/AI provider: set spend alerts at 50/80/100% of
  the monthly budget (`CostThreshold`).
- Neon: enable autoscaling with a maximum compute size, set a storage alert, and
  use the pooled URL for web to avoid connection storms.
- Resend: cap daily sends if available; monitor bounces/complaints.
- AI: `AI_DAILY_CALL_BUDGET` is DB-backed; alert when exhausted early.
- Delete stale preview branches/deployments monthly.
