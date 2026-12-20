# Environment variables

`@osquest/config` is the only package that reads `process.env` (the sole framework
exception is the `NEXT_RUNTIME` check in `apps/web/src/instrumentation.ts`, which is not
application configuration). Every variable is validated with zod at startup, and the
process exits with a message naming the missing or malformed variables. Values are never
included in error messages.

## Where env files live

| File | Committed | Purpose |
| --- | --- | --- |
| `.env.example` | yes | Local development placeholders. `pnpm dev` copies it to `.env` when `.env` is missing. |
| `.env` | no | Your local values. Existing shell/CI variables take precedence over this file. |
| `.env.test` | yes | Safe dummy values for tests, matching the CI Postgres service (`osquest_test`). Used by `loadTestEnv()` for config tests. |
| `.env.test.local` | no | Integration-test database URL (`TEST_DATABASE_URL`) for your local or hosted test database. Read only by `resolveTestDatabaseUrl()`; never read from `.env`. |
| `.env.local`, `.env.*.local` | no | Ignored if you create them. |

Loading order when `loadWebEnv()` / `loadWorkerEnv()` is called without an explicit source:

1. The variable is already in `process.env` (shell, CI, or host) — it wins.
2. Otherwise the value from the repository root `.env` is used, if that file exists.
3. Otherwise the variable is missing and validation fails with an `EnvValidationError`.

In production (Vercel, Railway, Fly) there is no `.env` file or workspace marker on disk,
so the config package validates the host-provided environment directly.

## Local Docker database (default)

The default local setup is Postgres 16 in Docker (`docker-compose.yml`, named
volume `osquest_postgres_data`). On first start against a fresh volume the
image creates the development database from `POSTGRES_DB`, and the init script
at `docker/postgres/init-databases.sh` (mounted into
`/docker-entrypoint-initdb.d/`) creates the separate test database:

| Database | Used by | Local URL (placeholder credentials) |
| --- | --- | --- |
| `osquest_dev` | development (`DATABASE_URL`) | `postgresql://osquest:osquest@localhost:5432/osquest_dev` |
| `osquest_test` | integration tests (`TEST_DATABASE_URL`) | `postgresql://osquest:osquest@localhost:5432/osquest_test` |

`scripts/dev.mjs` starts it with `docker compose up -d --wait postgres` when
`DATABASE_URL` points at a loopback host, so startup blocks until the
`pg_isready` healthcheck reports healthy. Existing volumes initialized before
this split only contain the old single database; run `pnpm db:reset:local` to
drop and recreate both databases (see below), or `docker compose down -v` for
a fully fresh first start.

`pnpm db:reset:local` drops and recreates `osquest_dev` and `osquest_test` in
the local container only. It refuses to run unless `DATABASE_URL` — and
`TEST_DATABASE_URL` when set — point at a loopback host, and it never prints a
URL. Run `pnpm db:migrate` afterwards to recreate the development schema.

## Hosted development database (optional)

Docker local development is the default (see "Local Docker database" above).
Hosted development is optional. If `DATABASE_URL` points anywhere other than
`localhost`, `127.0.0.1` or `::1`, `scripts/dev.mjs` skips `docker compose` entirely and
starts web and worker directly. With a loopback host the Docker behaviour is unchanged.
A `DATABASE_URL` already in `process.env` wins over `.env`, matching the loading order
above. `pnpm db:reset:local` always refuses to run in this hosted configuration.

The reference hosted setup is **Neon Postgres in the Singapore region** (`ap-southeast-1`).

- The URL contains a password. It lives only in the git-ignored `.env`. Never print,
  copy, paste into an issue, log or commit it.
- A hosted connection string carries `sslmode=require`. TLS certificate verification
  stays on: `pg` treats `sslmode=require` as full verification, and neither the scripts
  nor the worker add `rejectUnauthorized: false` or `sslmode=disable`. If a
  certificate check fails, fix the connection string or network instead of weakening it.
- `pnpm dev` decides only from the host and never echoes the URL. A missing or
  malformed `DATABASE_URL` skips Docker with a warning so env validation reports the
  real problem.
- At startup the worker connects once with `pg` (5 second connect timeout, 5 second
  query timeout), runs `select 1`, then logs `database reachable` before `ready`. On
  failure it logs `database unreachable: <reason> (<code>)` and exits with status 1.
  The reason is built from a short whitelist of error codes; the URL, host, user and
  password never appear.

### Tests must use a separate database

Never point tests at the development database, hosted or local Docker. Tests must use
a separate database, supplied only through `TEST_DATABASE_URL` (never `DATABASE_URL`):

- Resolution order for integration tests: `TEST_DATABASE_URL` in the environment, then
  the git-ignored repository-root `.env.test.local`. `.env` and `.env.test` are never used
  for `TEST_DATABASE_URL`.
- Local: the Compose init script creates `osquest_test` on the first start of
  a fresh volume (see "Local Docker database"); `pnpm db:reset:local` recreates
  it alongside `osquest_dev`. Put the local test URL in the shell environment
  or `.env.test.local`, not `.env`.
- CI: the committed `.env.test` targets `localhost:5432/osquest_test`, which
  matches the Postgres service container in `.github/workflows/ci.yml`. CI creates a
  second database `osquest` on the same container and exports
  `DATABASE_URL=.../osquest` and `TEST_DATABASE_URL=.../osquest_test` to the Test step,
  so the safety guard is exercised unweakened. (CI uses `osquest`, not
  `osquest_dev`; the names only need to differ.)
- Hosted: use a separate Neon database or branch (not the development database or
  branch) and put its URL in the shell environment or `.env.test.local`, which is
  git-ignored. Never commit a real URL or password.
- The guard (`resolveTestDatabaseUrl` / `assertSafeTestDatabaseUrl` in
  `@osquest/config`) fails fast when `TEST_DATABASE_URL` is missing/malformed or resolves
  to the same host, port and database as `DATABASE_URL`. Neon's `<endpoint>-pooler` host
  and the direct `<endpoint>` host are treated as the same server (the `-pooler` suffix
  is stripped from the first host label only). Error messages name the variable but never
  include the URL, host, user or password.

Example `.env.test.local` (git-ignored):

```dotenv
TEST_DATABASE_URL=postgresql://osquest:osquest@localhost:5432/osquest_test
```

That is the local Docker example; a hosted test database uses its own URL,
with `sslmode=require`, kept out of git.

Scripts such as `pnpm db:migrate` and `pnpm db:seed` (without `--test`) use `DATABASE_URL`
from the environment or `.env`. `pnpm db:seed --test` and `pnpm db:explain` require
`TEST_DATABASE_URL` and run the safety guard; they never touch the development database.

## Runtime matrix

`webEnv` is exported by `@osquest/config/web`; `workerEnv` by `@osquest/config/worker`.
Both are frozen objects validated when their module is imported. Each schema strips
variables that belong to the other runtime, so a runtime only ever receives what it needs.

| Variable | Web | Worker | Format / notes |
| --- | --- | --- | --- |
| `DATABASE_URL` | required | required | `postgres://` or `postgresql://` URL. Local Docker default: `postgresql://osquest:osquest@localhost:5432/osquest_dev` (test database: `.../osquest_test` via `TEST_DATABASE_URL`). Hosted development uses Neon Postgres in the Singapore region; a non-loopback host makes `pnpm dev` skip Docker (see "Hosted development database"). |
| `GITHUB_TOKENS` | not read | required | Comma-separated token pool, at least one token, no whitespace inside tokens, trimmed and deduplicated into `readonly string[]`. Never exposed to web code. |
| `AUTH_SECRET` | required | not read | At least 32 characters. Generate with `openssl rand -base64 32`. Used by Auth.js database sessions (`/api/auth/[...nextauth]`, `/login` contributor sign-in and `/admin` GitHub login). |
| `AUTH_GITHUB_ID` | required | not read | GitHub OAuth app client ID for Auth.js sign-in (`read:user` scope, `/login` and `/admin`). Never sent to the browser bundle. |
| `AUTH_GITHUB_SECRET` | required | not read | GitHub OAuth app client secret for Auth.js sign-in. OAuth access/refresh/ID tokens are dropped by the adapter and never stored. |
| `RESEND_API_KEY` | required | optional | Resend API key for transactional email. The web runtime validates it as required config but never sends email; the worker's `send-emails` job uses it to deliver queued `email_deliveries` rows and leaves them queued when unset. Never logged. |
| `EMAIL_FROM` | not read | optional | Sender used by the worker's Resend requests (e.g. `OSQuest <onboarding@resend.dev>` or a verified-domain sender), trimmed, 3–320 chars; defaults to `OSQuest <onboarding@resend.dev>`. |
| `CURATOR_EMAIL` | not read | optional | Valid email address that receives new-submission `curator_pending` notifications; when unset, passing submissions still become `checked` but no curator email row is queued. |
| `ADMIN_GITHUB_IDS` | required | not read | Comma-separated numeric GitHub user IDs, at least one, trimmed and deduplicated. Kept as strings (never JS numbers) because GitHub IDs are bigint. Enforced server-side on `/admin`, `/api/admin/review`, `/admin/system` and `/api/admin/system`: `getAdminActor` loads the fresh DB user, bootstraps the `admin` role for non-banned allow-listed users, and requires both `admin` role and allow-list membership (banned users are always rejected). Submission review pages/APIs additionally accept a stored non-banned `reviewer` (`getReviewerActor`), never a banned account. |
| `REVALIDATE_SECRET` | required | required | At least 32 characters. Shared by the web revalidation endpoint and the worker that calls it. |
| `SITE_URL` | required | required | `http://` or `https://` URL. Trailing slashes are stripped. Local default: `http://localhost:3000`. |
| `LOG_LEVEL` | optional | optional | `fatal`, `error`, `warn`, `info`, `debug`, `trace`, or `silent`. Defaults to `info`. Web logs JSON with scrubbed fields; worker uses pino with redaction/scrubbing. |
| `SENTRY_DSN` | optional | optional | `http(s)://<public-key>@<host>/<project-id>` Sentry-compatible DSN (max 2048). Leave unset to disable error reporting. Events contain only scrubbed exception summaries and sanitized context; request headers, cookies, bodies, IPs and identities are never sent. |
| `AI_RATING_ENABLED` | optional | not read | `true` or `false`, default `false`. Non-secret web flag telling claim gating whether the worker's AI rater is active (must match the worker AI configuration). Leave `false` when AI rating is unconfigured; with AI enabled, fresh provisional ratings wait up to `PROVISIONAL_GRACE_HOURS` (24h). Read by the live claim paths (`startClaim` via `/api/claims/start` and `POST /api/claims`). |
| `NODE_ENV` | optional | optional | `development`, `test`, or `production`. Defaults to `development`. Set by Vercel in production; the web proxy enables dev-only CSP/websocket allowances outside production and the worker logs revalidate failures at debug level outside production. |
| `WORKER_PORT` | not read | optional | Health server (`/healthz`) port, 1–65535. Defaults to `8081`. |
| `WORKER_ONLY_JOBS` | not read | optional | Comma-separated job names to register in this process (also `--only=a,b` CLI flag). Unknown names fail startup. |
| `PGBOSS_POLL_INTERVAL_SECONDS` | not read | optional | pg-boss worker polling interval per queue, whole seconds ≥1. Defaults to `5`. |
| `PGBOSS_MAINTENANCE_INTERVAL_SECONDS` | not read | optional | pg-boss maintenance/supervise/monitor interval, whole seconds ≥1. Defaults to `120`. Longer dev defaults reduce Neon wakeups; see docs/WORKER.md. |
| `AI_BASE_URL` | not read | optional | OpenAI-compatible API base URL for the worker AI issue rater (e.g. `https://api.example.com/v1`). Must be set together with `AI_MODEL` and `AI_API_KEY`; leaving all three unset disables AI rating and keeps heuristic fallback. |
| `AI_MODEL` | not read | optional | Model name sent to the OpenAI-compatible endpoint. Co-set with `AI_BASE_URL` and `AI_API_KEY`. |
| `AI_API_KEY` | not read | optional | Bearer key for the AI endpoint. Never logged or stored in the database. |
| `AI_DAILY_CALL_BUDGET` | not read | optional | Positive whole number of AI rating calls allowed per UTC day, default `500`. Every attempt, including retries, increments the persistent counter. |

`loadGitHubTokens()` is an optional loader exported by `@osquest/config` for opt-in
tooling such as `pnpm test:live`. It returns a frozen empty list when `GITHUB_TOKENS` is
unset or blank (so the live test skips silently) and still validates malformed values
without echoing them.

### Why the split

- `apps/web` must never call the GitHub API directly, so it cannot see `GITHUB_TOKENS`.
  Auth.js sign-in uses its own `AUTH_GITHUB_ID`/`AUTH_GITHUB_SECRET` OAuth app on the
  server and persists only database sessions/accounts (no OAuth tokens). `getAuth()`
  initializes lazily on first request, so importing route modules during build/test does
  not validate web env or open a database connection early.
- `apps/worker` has no auth or admin secrets, so it does not receive those values.
  Part 08 added optional worker email delivery config (`RESEND_API_KEY`, `EMAIL_FROM`,
  `CURATOR_EMAIL`) so queued submission notifications can be sent; the worker never
  renders templates or reads the admin allow-list. Web-only variables are absent from
  the worker config and vice versa. A missing variable
  for the other runtime is never an error.

## Usage

```ts
// apps/web server code (validated on first import, then frozen)
import { webEnv } from "@osquest/config/web";

// apps/worker code (validated on first import, then frozen)
import { workerEnv } from "@osquest/config/worker";

// Tests or scripts that want to validate an explicit object
import { EnvValidationError, parseWebEnv, parseWorkerEnv } from "@osquest/config";
```

- `apps/web/src/instrumentation.ts` calls `loadWebEnv()` when the Next.js server starts.
  `pnpm --filter @osquest/web dev` with a missing required variable exits immediately with
  a message such as:
  `Invalid web environment: AUTH_SECRET: is required. See docs/ENV.md.`
- `apps/worker/src/index.ts` imports `@osquest/config/worker` inside its entrypoint. A bad
  environment exits non-zero before the worker logs `ready`. It then runs the startup
  database check; an unreachable database logs the reason (never the URL) and exits
  non-zero before `ready`.
- Importing `@osquest/config` (the package root) does **not** validate anything eagerly; it
  only exports schemas, parsers, loaders and error types. Use the `./web`, `./worker` and
  `./test` subpaths for runtime-specific behaviour.

### `.env.test` loader

Tests should call `loadTestEnv()` from `@osquest/config/test` (or the package root) before
reading `process.env` or dynamically importing `@osquest/config/web` /
`@osquest/config/worker`:

```ts
import { loadTestEnv, parseWebEnv } from "@osquest/config";

loadTestEnv(); // loads <repo root>/.env.test, overriding ambient values by default
const env = parseWebEnv(process.env);
```

`loadTestEnv({ override: false })` keeps ambient values, and `loadTestEnv({ path })` loads a
different file. The default override makes tests deterministic and hermetic. `.env.test`
contains only fake credentials and is safe to commit.

## Adding a variable

In one commit:

1. Add it to the correct schema(s) in `packages/config/src/web-schema.ts` and/or
   `worker-schema.ts`.
2. Add a placeholder to `.env.example` (and `.env.test` if tests need it).
3. Document it in the table above and explain whether it is required in web, worker, or both.
4. Add a test in `packages/config/src/env.test.ts` covering the unhappy path.

## Security rules

- Never log env objects or raw values. `EnvValidationError` exposes `runtime`, `variables`
  and a message containing variable names and reasons only.
- Never commit `.env` or real secrets. Only `.env.example` and the fake `.env.test` values
  are tracked.
- Secrets are server-only. Anything exposed to browser bundles must use the `NEXT_PUBLIC_`
  prefix and must never contain credentials.
- Never store GitHub OAuth access tokens in the database (see root `AGENTS.md`). The
  Auth.js adapter allowlists account columns (`provider`, `providerAccountId`, `userId`,
  `type`, `scope`) and drops token fields; sessions are database rows and Auth.js logs
  only safe warning codes/error names, never tokens.
