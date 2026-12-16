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
- **Docker Desktop** (or Docker Engine with Compose v2) running locally for Postgres 16.

## Quickstart (5 commands)

```bash
nvm use                         # select Node 24 from .nvmrc (or install Node 24 manually)
npm install -g pnpm@12.29.0     # skip if pnpm 12.29.0 is already installed
pnpm install                    # install workspace dependencies and the pre-commit hook
pnpm dev                        # creates .env if missing, starts Postgres, web and worker
open http://localhost:3000      # Windows: start http://localhost:3000
```

`pnpm dev` is idempotent:

1. Copies `.env.example` to `.env` if `.env` is missing (local placeholder values only).
2. Starts the Postgres 16 container with `docker compose up -d --wait postgres` if it is not
   already running and healthy (named volume `osquest_postgres_data`).
3. Starts `apps/web` on <http://localhost:3000> and `apps/worker` together through Turborepo.
   The worker logs a JSON line with `"msg":"ready"`.

Press `Ctrl+C` to stop web and worker; Postgres stays running. Use `docker compose down` to
stop it, or `docker compose down -v` to also delete its data.

If Docker is not installed or the engine is not running, `pnpm dev` exits with a clear
message instead of starting only half the stack.

## Scripts

| Command | What it does |
| --- | --- |
| `pnpm dev` | Ensures `.env`, starts Postgres, then runs web and worker in watch mode. |
| `pnpm build` | Builds the worker (tsup) and web (Next.js) through Turborepo. |
| `pnpm typecheck` | Runs `tsc --noEmit` in every package through Turborepo. |
| `pnpm lint` | Runs `biome check .` across the repository. |
| `pnpm lint:fix` / `pnpm format` | Applies Biome safe fixes / formatting. |
| `pnpm test` | Runs all Vitest projects in a single process. |
| `pnpm test:turbo` | Runs each package's Vitest project through Turborepo. |
| `pnpm --filter @osquest/worker dev` | Runs only the worker (expects env exported by your shell). |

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
  DECISIONS.md Architecture decision table
  PART-*.md   Build plan for the ten parts
```

Internal packages export TypeScript source directly (just-in-time packages): there is no
separate build step to run before typechecking or testing. Next.js transpiles them with
`transpilePackages`, and tsup bundles them into the worker's `dist/` output.

## Environment

Copy `.env.example` to `.env` only if you want to edit local values; `pnpm dev` does it for
you. Required variables differ by runtime:

- **Web:** `DATABASE_URL`, `AUTH_SECRET`, `AUTH_GITHUB_ID`, `AUTH_GITHUB_SECRET`,
  `RESEND_API_KEY`, `ADMIN_GITHUB_IDS`, `REVALIDATE_SECRET`, `SITE_URL`; optional `LOG_LEVEL`.
- **Worker:** `DATABASE_URL`, `GITHUB_TOKENS`, `REVALIDATE_SECRET`, `SITE_URL`; optional
  `LOG_LEVEL`.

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

- No UI library, ORM or job queue is installed yet; those belong to later parts.
- `packages/core`, `packages/db` and `packages/github` contain only a package marker and a
  smoke test until Parts 02-04.
- `pnpm db:generate`, `pnpm db:migrate` and `pnpm db:seed` are added with Drizzle in Part 02.
- `docker-compose.yml` is for local development only. Production uses managed Postgres and
  host-provided environment variables.
