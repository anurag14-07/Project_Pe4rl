# AGENTS.md (repo root, applies to every agent session)

## Product
MUGEN is a public website that lists a hand-curated set of open-source repositories.
Visitors browse repos and their open issues without logging in. Clicking an issue asks
for GitHub login, records a "claim", then sends the user to the issue on github.com.
When the user's pull request is merged and closes that issue, the user earns points
based on the issue's rating. Points feed a leaderboard and profile decorations.
Maintainers submit repos by form; the owner (a single human) reviews and approves them.

## Stack (do not change without asking)
- TypeScript strict, pnpm workspaces + Turborepo, Node 20+
- apps/web: Next.js App Router (server components first), deployed on Vercel
- apps/worker: long-running Node process, deployed on Railway or Fly
- packages/db: PostgreSQL + Drizzle ORM + drizzle-kit migrations
- packages/core: pure TypeScript business logic (no I/O, no imports from other packages)
- packages/github: typed GitHub REST + GraphQL client
- packages/config: zod-validated environment variables
- Job queue: pg-boss (Postgres-backed). No Redis in v1.
- Auth: Auth.js (GitHub provider), minimum scope (read:user)
- Email: none. All communication is in-app notifications. Tests: Vitest. Lint/format: Biome. Logs: pino.

## Repository layout
apps/web, apps/worker, packages/db, packages/core, packages/github, packages/config, docs/

## Non-negotiable rules
1. Visitor requests NEVER call the GitHub API. Web reads Postgres only. Only the worker talks to GitHub.
2. Points live in an append-only ledger (point_events). Never store a mutable "total points" as the source of truth. Totals are computed or come from a materialized view.
3. Issue rating, its derived difficulty tier and points are FROZEN on the claim row at claim time (`rating_at_claim`, `difficulty_at_claim`, `points_at_claim`). Later label or rating changes never alter them.
4. Every job is idempotent. Running it twice must not duplicate rows or points. Use unique constraints plus ON CONFLICT.
5. All external input is validated with zod at the boundary (HTTP bodies, query params, GitHub responses, env vars).
6. Schema changes happen only through drizzle-kit migrations committed to git. Never edit a deployed migration.
7. Never log secrets or OAuth tokens. Never persist user OAuth access tokens in the database.
8. Pure logic (issue ratings, difficulty derivation, points, ranking) lives in packages/core and has unit tests. No network or DB there.
9. Do not invent GitHub API fields. When unsure, read the official docs or ask. Record any assumption in docs/DECISIONS.md.
10. Keep dependencies minimal. Justify each new one in the PR description.

## Conventions
- Names: snake_case in SQL, camelCase in TS, kebab-case for files and folders.
- Money-like or ID values: GitHub IDs are bigint in SQL and string in JSON. Never use JS number for them.
- Time: store timestamptz in UTC. Render in the user's locale only at the UI layer.
- Errors: return typed results at module boundaries (ok/err), throw only for programmer errors.
- Pagination: keyset (cursor) pagination, never OFFSET on large tables.
- Commits: one logical change per commit, conventional commit messages.

## Commands (keep these working at all times)
- pnpm install
- pnpm dev (web + worker + local Postgres)
- pnpm typecheck / pnpm lint / pnpm test
- pnpm db:generate / pnpm db:migrate / pnpm db:seed

## Definition of done (every task)
- Typecheck, lint and tests pass locally
- New behavior has tests; bug fixes have a regression test
- Migrations apply cleanly on an empty database AND on the previous schema
- No TODOs left without an issue note in docs/DECISIONS.md
- A short summary of what changed, what was assumed, and what is left

## How to work
1. Read this file and the AGENTS.md in the folder you are changing.
2. Write a short plan first (files to touch, risks). Wait only if a decision is irreversible or ambiguous.
3. Implement in small steps, running tests after each step.
4. If a requirement conflicts with a rule above, stop and report the conflict instead of choosing silently.
