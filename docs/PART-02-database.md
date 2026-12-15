# PART 02: Database schema and ledger

Goal: a correct, indexed, constraint-heavy PostgreSQL schema. Most bugs in this product are data bugs, so the schema carries as many rules as possible.
Depends on: 01. Blocks: 05, 06, 07, 08, 09.

## A. AGENTS.md block (save as `packages/db/AGENTS.md`)

- Schema lives in src/schema/*.ts (Drizzle). One file per domain: users, repos, issues, claims, ledger, submissions, decorations, system.
- Migrations: `pnpm db:generate` then review the SQL by hand before committing. Never edit applied migrations.
- Prefer database constraints over application checks: NOT NULL, CHECK, UNIQUE, FOREIGN KEY, partial unique indexes.
- GitHub IDs: bigint columns, mode "bigint" in Drizzle. Store the GraphQL node_id too where useful.
- Every table has created_at timestamptz default now(). Mutable tables also have updated_at maintained by trigger.
- point_events is append-only: no UPDATE or DELETE grants for the app role, enforced by a trigger that raises an exception.
- Every new query that serves a public page needs an index plan noted in the PR (EXPLAIN output for the main query).
- Export typed query helpers from src/queries/*, not raw tables, for anything used by more than one package.

## B. Agent prompt

````
ROLE
You are a senior database engineer. Read /AGENTS.md and packages/db/AGENTS.md first.

TASK
Design and implement the full v1 schema with Drizzle + drizzle-kit, plus seed data and typed query helpers.

TABLES (design the exact columns; justify any deviation in docs/DECISIONS.md)
- users: id, github_id (bigint unique), login (citext), avatar_url, role (user | reviewer | admin), created_at, banned_at nullable.
- accounts/sessions tables required by Auth.js Drizzle adapter, but WITHOUT storing access/refresh tokens.
- repos: id, github_id (bigint unique), node_id, owner, name, full_name (unique, citext), description, summary (curated text),
  primary_language, topics text[], license_spdx, stars, forks, open_issues_count, pushed_at, github_created_at,
  default_branch, is_archived, is_fork, status (listed | hidden | removed), listed_at, last_synced_at, sync_etag, trending_score numeric.
- repo_maintainers: repo_id, github_login, source (contributor | codeowners | submitter), rank.
- repo_snapshots: repo_id, day (date), stars, forks, open_issues. Primary key (repo_id, day). Used for "stars gained in 7 days".
- issues: id, github_id (bigint unique), node_id, repo_id, number, title, body_excerpt, state (open | closed), labels text[],
  comments_count, author_login, github_created_at, github_updated_at, difficulty (easy | medium | hard), difficulty_source (heuristic | label | manual),
  points int, last_synced_at. Unique (repo_id, number).
- claims: id, user_id, issue_id, difficulty_at_claim, points_at_claim, claimed_at, status (active | merged | abandoned | expired | rejected), resolved_pr_node_id nullable.
  Unique (user_id, issue_id).
- point_events (the ledger): id, user_id, claim_id nullable, pr_node_id, pr_url, points int (negative allowed), reason (merged_pr | revert | bonus | adjustment), meta jsonb, created_at.
  Unique (user_id, pr_node_id, reason). Append-only trigger.
- submissions: id, submitted_by, repo_url, owner, name, pitch, submitter_is_owner boolean nullable, status (pending | approved | rejected | auto_rejected), reject_reason, reviewed_by, created_at, reviewed_at.
  Partial unique index so only one pending submission per lower(repo_url).
- decorations: id, key (unique), name, description, rarity, asset_ref. user_decorations: user_id, decoration_id, awarded_at, primary key both.
- system: job_runs (name, started_at, finished_at, status, stats jsonb), http_cache (cache_key pk, etag, last_modified, body_hash, fetched_at), audit_log (actor_id, action, target, meta jsonb, created_at).

VIEWS
- leaderboard_all_time and leaderboard_monthly as MATERIALIZED views over point_events (SUM(points) grouped by user), with a unique index so
  REFRESH MATERIALIZED VIEW CONCURRENTLY works. Add a per-language variant only if it stays cheap; otherwise document it as a later step.

INDEXES (add and justify)
- repos: (status, trending_score desc), (primary_language), GIN on topics, GIN tsvector for full-text search over name+description+summary.
- issues: (repo_id, state), (state, difficulty), GIN on labels, (github_updated_at desc).
- claims: (user_id, status), (issue_id).
- point_events: (user_id, created_at), (created_at).

DELIVERABLES
1. Drizzle schema files, generated migration(s), reviewed SQL.
2. src/queries: listRepos (filters + keyset pagination), getRepoWithIssues, listIssues (filters + keyset), getLeaderboard, getUserTotals.
3. Seed script: 15 fake repos, 200 issues across difficulties, 20 users, claims and ledger rows exercising every status.
4. Integration tests (Vitest against a real Postgres from docker-compose or testcontainers): constraint violations, ledger append-only trigger,
   duplicate award blocked, partial unique submission index, keyset pagination stability, materialized view refresh.
5. docs/SCHEMA.md with an ER diagram in Mermaid and the reasoning for each constraint.

ACCEPTANCE CRITERIA
- Migrations apply on an empty DB and a second run is a no-op.
- Attempting UPDATE or DELETE on point_events fails in a test.
- Inserting the same (user, pr_node_id, reason) twice fails; ON CONFLICT DO NOTHING path is tested.
- The main catalog query uses an index for (status, trending_score) with 100k seeded repos (include EXPLAIN in docs/SCHEMA.md).

PROCESS
Plan first (table list and any deviation), then implement. Report assumptions at the end.
````
