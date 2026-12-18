# OSQuest

OSQuest lists a hand-curated set of open-source repositories and their open issues. Visitors
browse without an account; contributors sign in with GitHub, claim an issue, and earn points
when their merged pull request closes it. Maintainers submit repositories, and the owner
reviews them.

This repository is the **foundation** (Part 01): the full monorepo, tooling, environment
validation and local infrastructure are wired so later parts can plug in without rework.

## Prerequisites

- **Node.js 24 LTS** (pinned in `.nvmrc` and `package.json` `engines`). `nvm use` picks it up.
- **pnpm 12.29.0** (`npm install -g pnpm@12.29.0`, or `corepack enable` on Node installs that
  still bundle Corepack).
- **Postgres 16** — **Docker Desktop** (or Docker Engine with Compose v2) running locally
  is the default; Compose creates two databases on first start, `osquest_dev` for
  development and `osquest_test` for integration tests. A hosted Postgres (such as Neon
  in the Singapore region) remains supported; Docker is only started when
  `DATABASE_URL` points at `localhost`/`127.0.0.1`/`::1`.

## Quickstart (5 commands)

```bash
nvm use                         # select Node 24 from .nvmrc (or install Node 24 manually)
npm install -g pnpm@12.29.0     # skip if pnpm 12.29.0 is already installed
pnpm install                    # install workspace dependencies and the pre-commit hook
pnpm dev                        # creates .env if missing, starts Postgres (local only), web and worker
open http://localhost:3000      # Windows: start http://localhost:3000
```

`pnpm dev` is idempotent:

1. Copies `.env.example` to `.env` if `.env` is missing (local placeholder values only).
2. Only when `DATABASE_URL` points at a loopback host: starts the Postgres 16 container with
   `docker compose up -d --wait postgres` if it is not already running and healthy (named
   volume `osquest_postgres_data`). On the first start against a fresh volume, an init
   script creates the `osquest_test` database next to `osquest_dev`; use
   `pnpm db:reset:local` to drop and recreate both later. For a hosted database (for
   example Neon in the Singapore region, set in `.env`) this step is skipped and web and
   worker start directly.
3. Starts `apps/web` on <http://localhost:3000> and `apps/worker` together through Turborepo.
   The worker pings the database once, logs `"msg":"database reachable"` (or a clear error
   without the URL and exits non-zero), then logs a JSON line with `"msg":"ready"`.

Press `Ctrl+C` to stop web and worker; Postgres stays running. Use `docker compose down` to
stop it, or `docker compose down -v` to also delete its data.

With a local database, if Docker is not installed or the engine is not running, `pnpm dev`
exits with a clear message instead of starting only half the stack. Tests must use a separate
database from development; see [docs/ENV.md](docs/ENV.md).

## Scripts

| Command | What it does |
| --- | --- |
| `pnpm dev` | Ensures `.env`, starts Docker Postgres only for a local `DATABASE_URL`, then runs web and worker in watch mode. |
| `pnpm build` | Builds the worker (tsup) and web (Next.js) through Turborepo. |
| `pnpm typecheck` | Runs `tsc --noEmit` in every package through Turborepo. |
| `pnpm lint` | Runs `biome check .` across the repository. |
| `pnpm lint:fix` / `pnpm format` | Applies Biome safe fixes / formatting. |
| `pnpm test` | Runs all Vitest projects in a single process. Integration tests in `@osquest/db` need a separate `TEST_DATABASE_URL` (environment or git-ignored `.env.test.local`); see [docs/ENV.md](docs/ENV.md). |
| `pnpm test:turbo` | Runs each package's Vitest project through Turborepo. |
| `pnpm db:generate` | Generates a Drizzle migration from `packages/db/src/schema` (`drizzle-kit generate`). Review the SQL before committing. |
| `pnpm db:migrate` | Applies committed migrations to `DATABASE_URL` (environment or `.env`). |
| `pnpm db:seed` | Runs the deterministic seed against `DATABASE_URL`. `pnpm db:seed --test` runs it against `TEST_DATABASE_URL` (safety guard applies). |
| `pnpm db:reset:local` | Drops and recreates the local Docker databases `osquest_dev` and `osquest_test`. Refuses to run unless `DATABASE_URL` (and `TEST_DATABASE_URL` when set) point at localhost; never prints a URL. |
| `pnpm db:explain` | Manual 100k-repo `EXPLAIN (ANALYZE, BUFFERS)` check for the catalog query; runs only on the disposable test database from `TEST_DATABASE_URL`. Never part of `pnpm test`. |
| `pnpm --filter @osquest/worker dev` | Runs only the worker using `.env` or shell env; does not start Postgres. |
| `pnpm worker:rerate` | Re-rates heuristic/label issues for future claims (skips manual/AI/calibrated rows, never changes frozen claims) and enqueues `revalidate-web`. |
| `pnpm worker:rate-ai [--dry-run] [--limit N]` | AI-rates issues in listed repos with optional preview and limit; counts every attempt against the daily DB-backed budget. |

Individual packages also expose `typecheck`, `lint`, and `test` scripts, so
`pnpm exec turbo run lint --filter=@osquest/config` works too.

## Workspace layout

```text
apps/
  web/        Next.js App Router (server components first, no UI library yet)
  worker/     Long-running Node process (tsx in dev, tsup for build, pino logs)
packages/
  config/     Zod-validated env: webEnv, workerEnv, loadTestEnv (only reader of process.env)
  core/       Pure business logic (no I/O, no imports from other packages)
  db/         PostgreSQL + Drizzle ORM and migrations (Part 02)
  github/     Typed GitHub REST + GraphQL client (Part 04)
docs/
  ENV.md      Variable reference, runtime matrix, loading order, test loader
  SCHEMA.md   ER diagram, constraints, indexes, query plans (EXPLAIN)
  DECISIONS.md Architecture decision table
  PART-*.md   Build plan for the ten parts
```

Internal packages export TypeScript source directly (just-in-time packages): there is no
separate build step to run before typechecking or testing. Next.js transpiles them with
`transpilePackages`, and tsup bundles them into the worker's `dist/` output.

## Environment

Copy `.env.example` to `.env` only if you want to edit local values; `pnpm dev` does it for
you. Local Docker defaults use placeholder credentials: `DATABASE_URL` points at the
`osquest_dev` database and `TEST_DATABASE_URL` (in `.env.test.local` or the shell
environment, never `.env`) at `osquest_test`, both on `localhost:5432`. Required variables
differ by runtime:

- **Web:** `DATABASE_URL`, `AUTH_SECRET`, `AUTH_GITHUB_ID`, `AUTH_GITHUB_SECRET`,
  `RESEND_API_KEY`, `ADMIN_GITHUB_IDS`, `REVALIDATE_SECRET`, `SITE_URL`; optional `LOG_LEVEL`.
- **Worker:** `DATABASE_URL`, `GITHUB_TOKENS`, `REVALIDATE_SECRET`, `SITE_URL`; optional
  `LOG_LEVEL`. Optional AI ratings: set `AI_BASE_URL`, `AI_MODEL` and `AI_API_KEY` together
  to enable the worker AI rater; optional `AI_DAILY_CALL_BUDGET` (default 500 calls per
  UTC day). Leaving all three AI variables unset disables AI and keeps heuristic/label
  ratings.

Startup fails fast with the variable name (never its value) when a required variable is
missing or malformed. See [docs/ENV.md](docs/ENV.md) for formats, loading order, the
`.env.test` loader, and how to add a variable.

## Quality gates

- **Biome** handles linting and formatting for TypeScript, JSON, CSS and YAML. Markdown is
  excluded so existing docs are not reformatted.
- **Vitest** is configured at the root with one project per package (`vitest.config.ts` in
  each workspace). `pnpm test` runs all projects in one process; `pnpm test:turbo` caches
  each package separately.
- **Lefthook** installs a `pre-commit` hook during `pnpm install` that runs
  `biome check --write` on staged JavaScript/TypeScript/JSON/CSS files. Use
  `git commit --no-verify` to bypass it in an emergency.
- **GitHub Actions** (`.github/workflows/ci.yml`) runs on every push and pull request with a
  Postgres 16 service container: cached pnpm install, `pnpm typecheck`, `pnpm lint`,
  `pnpm test`.

## Current scope

- No UI library or job queue is installed yet; those belong to later parts.
- `packages/db` contains the Drizzle schema, migrations (`drizzle/`), typed query helpers (`src/queries/`), deterministic seed, integration tests and the manual `EXPLAIN` script. `packages/core` and `packages/github` contain only package markers and smoke tests until Parts 03-04.
- Integration tests use a **separate** database via `TEST_DATABASE_URL` (environment or git-ignored `.env.test.local`); the guard in `@osquest/config` refuses to run when it is missing or points at the same database as `DATABASE_URL`. Locally, Compose creates `osquest_test` next to `osquest_dev` (init script on first start; `pnpm db:reset:local` recreates both). CI uses one Postgres 16 service container with two databases (`osquest` and `osquest_test`).
- `docker-compose.yml` is for local development only. Development may use a hosted Neon
  Postgres in the Singapore region via `.env`; production uses managed Postgres and
  host-provided environment variables. `pg` is shared by the worker startup check and
  `packages/db` (Drizzle's `node-postgres` driver).
