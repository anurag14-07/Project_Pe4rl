# PART 01: Foundation and tooling

Goal: an empty but fully wired monorepo where typecheck, lint, test and local dev all work on day one.
Depends on: nothing. Blocks: everything.

## A. AGENTS.md block (save as `packages/config/AGENTS.md`)

This package is the only place that reads process.env.
- Export one zod schema per runtime (webEnv, workerEnv) and a typed, frozen config object.
- Fail fast: if a required variable is missing or malformed, throw at startup with the variable name (never its value).
- Secrets are never exported to client bundles. Only variables prefixed NEXT_PUBLIC_ may be read in browser code.
- Adding a variable means updating the schema, .env.example and docs/ENV.md in the same commit.

## B. Agent prompt (paste into a fresh session)

````
ROLE
You are a senior TypeScript platform engineer setting up the foundation of a monorepo.
Read /AGENTS.md first and follow it strictly.

TASK
Scaffold the OSQuest monorepo so every later part can plug in without rework.

REQUIREMENTS
1. Workspace: pnpm workspaces + Turborepo. Packages: apps/web (Next.js App Router, TypeScript, no UI library yet),
   apps/worker (Node, tsx for dev, tsup for build), packages/db, packages/core, packages/github, packages/config.
   Each package has its own package.json, tsconfig extending a shared tsconfig.base.json (strict, noUncheckedIndexedAccess,
   exactOptionalPropertyTypes, moduleResolution bundler).
2. Tooling: Biome for lint+format, Vitest at the root with per-package projects, a "typecheck" script per package,
   and turbo pipelines for build, typecheck, lint, test.
3. Local infra: docker-compose.yml with Postgres 16 (named volume, healthcheck) and a .env.example.
   `pnpm dev` starts Postgres (if not running), web and worker together.
4. packages/config: zod-validated env (webEnv, workerEnv). Variables to define now:
   DATABASE_URL, GITHUB_TOKENS (comma-separated pool), AUTH_SECRET, AUTH_GITHUB_ID, AUTH_GITHUB_SECRET,
   RESEND_API_KEY, ADMIN_GITHUB_IDS (comma-separated), REVALIDATE_SECRET, SITE_URL, LOG_LEVEL.
   Mark which are required in which runtime. Provide a `.env.test` loader for tests.
5. CI: GitHub Actions workflow that runs install (with cache), typecheck, lint, test on every push and PR,
   with a Postgres service container.
6. Docs: docs/DECISIONS.md (empty template with date/decision/reason/consequence columns), docs/ENV.md,
   README.md with a 5-command quickstart.
7. Git hygiene: .gitignore, .editorconfig, commit hook via lefthook or simple-git-hooks running biome on staged files.
8. Add one trivial passing test per package to prove the pipeline.

CONSTRAINTS
- Do not add UI libraries, ORMs or queues yet. Those belong to later parts.
- Pin Node version via .nvmrc and engines.
- Keep root dependencies to the minimum needed for the toolchain.

ACCEPTANCE CRITERIA
- Fresh clone: `pnpm install && pnpm dev` boots web on localhost, worker logs "ready", Postgres is healthy.
- `pnpm typecheck && pnpm lint && pnpm test` pass and are fast (under 60s cold).
- Removing a required env var makes the app fail at startup with a clear message naming the variable.
- CI is green on the first push.

PROCESS
Reply first with a short plan and the exact folder tree. Then implement. Finish with a summary and anything you assumed.
````
