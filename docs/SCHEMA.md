# Database schema

Source of truth: `packages/db/src/schema/*.ts` (Drizzle ORM). Migrations live in
`packages/db/drizzle/`:

- `0000_init.sql` — tables, enums, indexes, checks, foreign keys; prepends
  `CREATE EXTENSION IF NOT EXISTS citext`.
- `0001_guards_and_views.sql` — `set_updated_at()` triggers, append-only triggers on
  `point_events`, and the `leaderboard_all_time` / `leaderboard_monthly` materialized
  views with unique indexes.
- `0002_issue_ratings.sql` — adds `issue_rating_source` and the numeric rating
  columns/constraints to `issues` and `claims`; hand-edited to backfill existing rows
  before setting `NOT NULL` (issues map easy/medium/hard → 600/1200/2000 and
  recompute `points = rating / 10`; legacy claims keep historical `points_at_claim`
  and 10/30/80 and only gain `rating_at_claim` = 600/1200/2000).

The typed query helpers in `packages/db/src/queries/` are the supported read/write API
for other packages (`listRepos`, `listIssues`, `getRepoWithIssues`, `getLeaderboard`,
`getUserTotals`, `refreshLeaderboards`). All inputs are validated with zod at the
boundary and all pagination is keyset (cursor) based.

## ER diagram

```mermaid
erDiagram
    users ||--o{ accounts : "has"
    users ||--o{ sessions : "has"
    users ||--o{ claims : "claims"
    users ||--o{ point_events : "earns"
    users ||--o{ submissions : "submits"
    users ||--o{ submissions : "reviews"
    users ||--o{ user_decorations : "wears"
    users ||--o{ audit_log : "acts"

    repos ||--o{ repo_maintainers : "maintained by"
    repos ||--o{ repo_snapshots : "daily snapshots"
    repos ||--o{ issues : "has"

    issues ||--o{ claims : "claimed via"
    claims ||--o{ point_events : "awards"

    decorations ||--o{ user_decorations : "awarded as"

    users {
        uuid id PK
        bigint github_id UK
        citext login UK
        text avatar_url
        user_role role
        text name
        citext email UK_nullable
        timestamptz email_verified
        text image
        timestamptz created_at
        timestamptz updated_at
        timestamptz banned_at
    }

    accounts {
        text provider PK
        text provider_account_id PK
        uuid user_id FK
        text type
        text scope
        timestamptz created_at
        timestamptz updated_at
    }

    sessions {
        text session_token PK
        uuid user_id FK
        timestamptz expires
        timestamptz created_at
        timestamptz updated_at
    }

    verification_tokens {
        text identifier PK
        text token PK
        timestamptz expires
        timestamptz created_at
    }

    repos {
        uuid id PK
        bigint github_id UK
        text node_id UK
        citext owner
        citext name
        citext full_name UK
        text description
        text summary
        text primary_language
        text_array topics
        text license_spdx
        int stars
        int forks
        int open_issues_count
        timestamptz pushed_at
        timestamptz github_created_at
        text default_branch
        bool is_archived
        bool is_fork
        repo_status status
        timestamptz listed_at
        timestamptz last_synced_at
        text sync_etag
        numeric trending_score
        tsvector search_vector
        timestamptz created_at
        timestamptz updated_at
    }

    repo_maintainers {
        uuid repo_id PK
        citext github_login PK
        maintainer_source source PK
        int rank
        timestamptz created_at
        timestamptz updated_at
    }

    repo_snapshots {
        uuid repo_id PK
        date day PK
        int stars
        int forks
        int open_issues
        timestamptz created_at
        timestamptz updated_at
    }

    issues {
        uuid id PK
        bigint github_id UK
        text node_id UK
        uuid repo_id FK
        int number
        text title
        text body_excerpt
        int mentioned_files_count
        issue_state state
        text_array labels
        int comments_count
        citext author_login
        timestamptz github_created_at
        timestamptz github_updated_at
        int rating
        issue_rating_source rating_source
        jsonb rating_reasons
        text rating_model
        text rating_prompt_version
        text rating_input_hash
        int points
        timestamptz last_synced_at
        timestamptz created_at
        timestamptz updated_at
    }

    claims {
        uuid id PK
        uuid user_id FK
        uuid issue_id FK
        issue_difficulty difficulty_at_claim "nullable (legacy only)"
        int rating_at_claim
        int points_at_claim
        timestamptz claimed_at
        claim_status status
        text resolved_pr_node_id
        timestamptz created_at
        timestamptz updated_at
    }

    ai_daily_usage {
        date day PK
        int calls
        timestamptz created_at
        timestamptz updated_at
    }

    point_events {
        uuid id PK
        uuid user_id FK
        uuid claim_id FK
        text pr_node_id
        text pr_url
        int points
        point_reason reason
        jsonb meta
        timestamptz created_at
    }

    submissions {
        uuid id PK
        uuid submitted_by FK
        text repo_url
        citext owner
        citext name
        text pitch
        bool submitter_is_owner
        submission_status status
        text reject_reason
        uuid reviewed_by FK
        timestamptz created_at
        timestamptz reviewed_at
        timestamptz updated_at
    }

    decorations {
        uuid id PK
        text key UK
        text name
        text description
        decoration_rarity rarity
        text asset_ref
        timestamptz created_at
        timestamptz updated_at
    }

    user_decorations {
        uuid user_id PK
        uuid decoration_id PK
        timestamptz awarded_at
        timestamptz created_at
    }

    job_runs {
        uuid id PK
        text name
        timestamptz started_at
        timestamptz finished_at
        job_status status
        jsonb stats
        timestamptz created_at
        timestamptz updated_at
    }

    http_cache {
        text cache_key PK
        text etag
        text last_modified
        text body_hash
        timestamptz fetched_at
        timestamptz created_at
        timestamptz updated_at
    }

    audit_log {
        uuid id PK
        uuid actor_id FK
        text action
        text target
        jsonb meta
        timestamptz created_at
    }
```

Materialized views (not shown as entities; derived read models over `point_events`):

- `leaderboard_all_time(user_id, total_points, event_count, last_event_at)` with unique
  index on `user_id`.
- `leaderboard_monthly(user_id, month, total_points, event_count)` with unique index on
  `(user_id, month)`; `month` is the UTC calendar month start.

## Conventions

- UUID primary keys (`gen_random_uuid()`), timestamptz stored in UTC, GitHub IDs are
  `bigint` in SQL and strings in JSON/TS (`mode: "bigint"`); never JS numbers.
- `citext` for logins, repo owner/name/full_name, issue author and submission names so
  lookups and uniqueness are case-insensitive.
- Every table has `created_at timestamptz NOT NULL DEFAULT now()`. Mutable tables also
  have `updated_at`; the `set_updated_at()` trigger (migration 0001) overwrites it on
  every UPDATE for: `users`, `accounts`, `sessions`, `repos`, `repo_maintainers`,
  `repo_snapshots`, `issues`, `claims`, `submissions`, `decorations`, `job_runs`,
  `http_cache`, `ai_daily_usage`. `verification_tokens`, `point_events`,
  `user_decorations` and `audit_log` are insert-only/immutable and have no
  `updated_at`.
- Enums: `user_role`, `maintainer_source`, `repo_status`, `issue_state`,
  `issue_difficulty` (legacy claims only: `easy | medium | hard`),
  `issue_rating_source` (`heuristic | label | manual | ai | calibrated`; `calibrated`
  reserved), `claim_status`, `point_reason`,
  `submission_status`, `decoration_rarity` (`common | rare | epic | legendary`),
  `job_status`.

## Constraints and why they exist

### `users`, `accounts`, `sessions`, `verification_tokens` (Auth.js)

- `users.github_id` unique: one OSQuest account per GitHub numeric ID.
- `users.login` unique (`citext`): one row per current GitHub login. GitHub logins can be
  renamed and later reused, so the Part 07 login upsert must first clear the login from
  any other row, then update the current `github_id` row in a transaction (see
  `docs/DECISIONS.md`).
- `users.email` partial unique index where `email IS NOT NULL`: multiple users without an
  email are allowed; duplicate case-insensitive emails are rejected.
- `users.name`, `email`, `email_verified`, `image` are nullable Auth.js adapter fields.
- `accounts` PK `(provider, provider_account_id)`, `sessions` PK `session_token`,
  `verification_tokens` PK `(identifier, token)` match the Auth.js Drizzle adapter.
- `accounts` intentionally has **no** token columns (`access_token`, `refresh_token`,
  `id_token`, `token_type`, `expires_at`, `session_state`): OAuth tokens are never
  persisted (AGENTS.md rule 7). Adapter calls that pass token fields are ignored by
  Drizzle and nothing token-like is stored. A schema test asserts this.
- `accounts.user_id` and `sessions.user_id` cascade on user delete; `sessions.expires`
  is required.

### `repos`, `repo_maintainers`, `repo_snapshots`

- `repos.github_id`, `node_id` and `full_name` are unique; `full_name`, `owner`, `name`
  are `citext` so `Acme/Widget` and `acme/widget` collide.
- `repos.stars`, `forks`, `open_issues_count` have `>= 0` checks; default `status` is
  `hidden` so unapproved/synced rows are never public by accident.
- Check `status <> 'listed' OR listed_at IS NOT NULL`: a listed repo must record when it
  was listed (ordering/audit), while hidden/removed rows may have null `listed_at`.
- `trending_score` is `numeric(14,4) NOT NULL DEFAULT 0` (fixed precision for deterministic
  ordering; comes back as a string).
- `search_vector` is a generated stored `tsvector`:
  `to_tsvector('english', name)` weighted A, `description` B, `summary` C. Generated so it
  cannot drift from the source columns and needs no application writes.
- `topics` is `text[]` default `'{}'`.
- `repo_maintainers`: composite PK `(repo_id, github_login, source)` so the same login can
  appear from contributor/codeowners/submitter sources, `rank >= 0`, cascade with repo.
- `repo_snapshots`: PK `(repo_id, day)` (one snapshot per repo per day, used for "stars
  gained in 7 days"), non-negative counters, cascade with repo.

### `issues`

- `github_id` and `node_id` unique globally; `(repo_id, number)` unique so an issue number
  is unique only within its repository.
- Checks: `number > 0`, `comments_count >= 0`, `points >= 0`.
- `rating` is an integer from `500` to `2500` in steps of `10`
  (`issues_rating_range_check`); `rating_source` defaults to `heuristic`;
  `rating_reasons` is a JSONB array (`issues_rating_reasons_array_check`,
  default `'[]'`).
- `points` is derived from the rating: `issues_points_rating_check` enforces
  `points = rating / 10` (integer division; accurate because ratings step by 10).
- AI provenance columns `rating_model`, `rating_prompt_version` and
  `rating_input_hash` are either all `NULL` or all non-`NULL` with a non-empty
  hash (`issues_rating_ai_metadata_check`). `mentioned_files_count` is nullable
  (`NULL OR >= 0`), counted from the full raw body before truncation.
- `github_created_at` and `github_updated_at` are required (freshness/ordering),
  `state` and `rating_source` are enums, `labels` defaults to `'{}'`.
- `repo_id` cascades: deleting a repo removes its issues.

### `claims`

- Unique `(user_id, issue_id)`: one claim row per user/issue; re-claiming updates/uses
  that row rather than duplicating it.
- **No** partial unique index for "one active claim per issue": several users may hold
  active claims on the same issue; the first merged PR closing the issue wins in
  application logic. See `docs/DECISIONS.md`.
- `difficulty_at_claim` (legacy, nullable for new claims), `rating_at_claim` and
  `points_at_claim` are not references — they are frozen copies taken at claim
  time, so later label/rating or points-policy changes never alter an existing
  claim (AGENTS.md rule 3). `points_at_claim >= 0` and
  `claims_rating_at_claim_check` accepts legacy ratings (100–3000 in steps of
  100) or new ratings (500–2500 in steps of 10). Legacy rows backfilled from the
  three-tier system keep their historical frozen points (10/30/80),
  `difficulty_at_claim` and `rating_at_claim` 600/1200/2000.
- Check `status <> 'merged' OR resolved_pr_node_id IS NOT NULL`: a merged claim must name
  the PR that resolved it.
- Foreign keys `user_id` / `issue_id` use `ON DELETE RESTRICT` so a user or issue with
  claim history cannot be silently removed.

### `point_events` (the ledger)

- Unique `(user_id, pr_node_id, reason)` is the idempotency key: applying the same award
  (or revert/bonus/adjustment for the same PR) twice fails with `23505`, and workers can
  use `INSERT ... ON CONFLICT DO NOTHING`. Same PR with a different reason (for example
  `merged_pr` then `revert`) is allowed.
- `points` has no `>= 0` check: negative rows are legitimate `revert`/`adjustment`
  entries. Totals are always computed from this append-only ledger; there is no mutable
  total column.
- `claim_id` is nullable (bonus/adjustment rows may not reference a claim) and uses
  `ON DELETE RESTRICT`; `user_id` likewise.
- Append-only enforcement (migration 0001): trigger `point_events_no_update_delete`
  (`BEFORE UPDATE OR DELETE FOR EACH ROW`) and `point_events_no_truncate`
  (`BEFORE TRUNCATE FOR EACH STATEMENT`) call `prevent_point_events_mutation()`, which
  raises `restrict_violation` with message `point_events is append-only: <OP> is not
  allowed`. Integration tests cover UPDATE, DELETE and TRUNCATE; the test cleanup helper
  disables USER triggers only on the test DB and always re-enables them.
- No `updated_at`: rows are immutable.

### `submissions`

- Partial unique index on `lower(repo_url) WHERE status = 'pending'`: at most one pending
  submission per URL regardless of case; once rejected/approved, a new pending submission
  is allowed. (`lower(text)` is used instead of `citext` because `repo_url` is full URL
  text; owner/name are `citext`.)
- Check `status <> 'pending' OR (reviewed_at IS NULL AND reviewed_by IS NULL AND
  reject_reason IS NULL)`: a pending row cannot already carry review data.
- Check `reviewed_by IS NULL OR reviewed_at IS NOT NULL`: whoever reviewed it must be
  paired with a review timestamp.
- Check `reject_reason IS NULL OR status IN ('rejected', 'auto_rejected')`: rejection
  reasons only exist on rejected states.
- `submitted_by` and `reviewed_by` reference `users` with `ON DELETE RESTRICT`.

### `decorations`, `user_decorations`

- `decorations.key` unique (stable slug for lookups/assets); `rarity` enum
  `common | rare | epic | legendary`; `asset_ref` text.
- `user_decorations` PK `(user_id, decoration_id)` prevents awarding the same decoration
  twice; both foreign keys cascade on delete; index on `decoration_id` supports reverse
  lookups.

### System tables

- `job_runs`: index `(name, started_at DESC NULLS LAST)` for latest run per job; checks
  `finished_at IS NULL OR finished_at >= started_at` and
  `(status = 'running' AND finished_at IS NULL) OR (status <> 'running' AND
  finished_at IS NOT NULL)` so a finished status always has an end timestamp and a
  running job has none.
- `http_cache`: `cache_key` PK; check that at least one validator (`etag`,
  `last_modified`, `body_hash`) is present.
- `ai_daily_usage`: UTC-day PK `day`, non-negative `calls` integer counter
  (`ai_daily_usage_calls_check`), `updated_at` maintained by `set_updated_at()`.
- `audit_log`: immutable log (`id`, nullable `actor_id` with `ON DELETE SET NULL`,
  `action`, `target`, `meta`, `created_at`); index on `created_at DESC` for recent-first
  review pages.

## Indexes and query → index map

| Index | Definition | Serves |
| --- | --- | --- |
| `repos_github_id_key`, `repos_node_id_key`, `repos_full_name_key` | unique btree | Sync upserts by GitHub ID/node ID; repo lookup by full name; case-insensitive `full_name`. |
| `repos_status_trending_idx` | `(status, trending_score DESC NULLS LAST, id DESC NULLS LAST)` | Default catalog `listRepos`: `WHERE status = $1 ORDER BY trending_score DESC NULLS LAST, id DESC NULLS LAST LIMIT n`. Equality on `status` + matching order gives an index scan with no sort. |
| `repos_primary_language_idx` | `(primary_language)` | Language filter / future language facets. With the default catalog order, the planner may still walk `repos_status_trending_idx` and filter by language; this index supports language-first lookups. |
| `repos_topics_gin_idx` | GIN `(topics)` | `listRepos({ topic })` (`topics @> ARRAY[$1]`). |
| `repos_search_vector_gin_idx` | GIN `(search_vector)` | `listRepos({ search })` (`search_vector @@ websearch_to_tsquery('english', $1)`). |
| `issues_github_updated_at_idx` | `(github_updated_at DESC NULLS LAST, id DESC NULLS LAST)` | `listIssues` default ordering `ORDER BY github_updated_at DESC NULLS LAST, id DESC NULLS LAST` and keyset cursor predicate. |
| `issues_repo_state_idx` | `(repo_id, state)` | Repo detail issue lists filtered by repo (and optionally state). |
| `issues_state_rating_idx` | `(state, rating)` | Open/rating-range issue filters (`minRating`/`maxRating`) across repos. |
| `issues_state_rating_id_idx` | `(state, rating, id)` | `sort=rating` keyset pagination (rating DESC, id DESC) across repos. |
| `issues_labels_gin_idx` | GIN `(labels)` | `listIssues({ label })` (`labels @> ARRAY[$1]`). |
| `claims_user_status_idx` | `(user_id, status)` | A user's active/merged claims (profile, claim checks). |
| `claims_issue_id_idx` | `(issue_id)` | Claims for an issue (verification/winner resolution). |
| `point_events_user_id_created_at_idx` | `(user_id, created_at)` | `getUserTotals(userId)`: per-user all-time sum and current-UTC-month `FILTER`; also per-user ledger history. |
| `point_events_user_id_pr_node_id_reason_key` | unique btree | Idempotent award/ON CONFLICT target on `(user_id, pr_node_id, reason)`. |
| `point_events_created_at_idx` | `(created_at)` | Global ledger/monthly aggregates and ordering. |
| `leaderboard_all_time` unique index | unique btree `(user_id)` | Required for `REFRESH MATERIALIZED VIEW CONCURRENTLY`; also joins to `users`. |
| `leaderboard_monthly` unique index | unique btree `(user_id, month)` | Required for concurrent refresh and month lookups in `getLeaderboard(period=monthly)`. |
| `submissions_pending_repo_url_key` | unique partial `(lower(repo_url)) WHERE status='pending'` | Blocks duplicate pending submissions case-insensitively. |
| `submissions_status_created_at_idx` | `(status, created_at)` | Pending/review queue ordered by age. |
| `accounts_user_id_idx`, `sessions_user_id_idx` | btree `(user_id)` | Auth.js lookups/cleanup by user. |
| `job_runs_name_started_at_idx` | `(name, started_at DESC NULLS LAST)` | Latest job run per job name. |
| `audit_log_created_at_idx` | `(created_at DESC NULLS LAST)` | Recent audit pages. |

Keyset pagination: cursor payloads embed the last row's sort key. Catalog cursors are
`(trending_score, id)`, issue cursors `(github_updated_at, id)` or `(rating, id)` for
`sort=rating`, and leaderboard cursors
`(total_points, user_id ascending tiebreak)`. The `id` / `user_id` tiebreaker makes order
total and prevents skipped or duplicated rows when scores/timestamps tie or when new rows
arrive mid-pagination (covered by integration tests). Cursor values are base64url JSON
and validated with zod; malformed cursors throw `InvalidCursorError` without echoing the
input.

All query helpers parse inputs with zod (`parseInput`): UUIDs, enum values, trimmed search
strings with max lengths, `limit` clamped to 1..50 (leaderboard up to 100), and reject
`month` unless `period=monthly`.

## Leaderboards and materialized views

- `leaderboard_all_time` sums all `point_events` per user; `leaderboard_monthly` sums per
  user and UTC calendar month:
  `date_trunc('month', created_at AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'`.
- `refreshLeaderboards()` runs `REFRESH MATERIALIZED VIEW CONCURRENTLY` for both views
  (concurrent refresh needs the unique indexes above).
- `getLeaderboard` joins `users` to filter out users with `banned_at IS NOT NULL` and
  returns `login`/`avatar_url`, ordered by `total_points DESC, users.id ASC`.
  `period=monthly` defaults to the current UTC month and accepts `month=YYYY-MM`.
- A per-language leaderboard view is deferred (see `docs/DECISIONS.md`): it would need to
  map each `point_event` through claims → issues → repos and its refresh cost is not
  justified for v1.

## EXPLAIN: catalog query on 100,000 repos

Run manually with `pnpm db:explain` (`packages/db/scripts/explain-catalog.ts`). It resolves
only `TEST_DATABASE_URL` (guard applies), resets the test database schema, applies
migrations, inserts 100,000 repos (95,000 `listed`, 5,000 `hidden`, varied languages and
trending scores), runs `ANALYZE repos`, and `EXPLAIN (ANALYZE, BUFFERS)`s the SQL shape of
`listRepos()` with default inputs (`limit 20` → `LIMIT 21`). It fails if the plan does not
use `repos_status_trending_idx` or includes a sequential scan on `repos`. Not part of
`pnpm test`.

Captured 2026-12-16 against the hosted Neon test database:

```sql
select "id", "github_id", "node_id", "owner", "name", "full_name", "description",
       "summary", "primary_language", "topics", "license_spdx", "stars", "forks",
       "open_issues_count", "pushed_at", "github_created_at", "default_branch",
       "is_archived", "is_fork", "status", "listed_at", "last_synced_at", "sync_etag",
       "trending_score", "search_vector", "created_at", "updated_at"
from "repos"
where "repos"."status" = $1
order by "repos"."trending_score" desc nulls last, "repos"."id" desc nulls last
limit $2
```

```text
Limit  (cost=0.42..4.50 rows=21 width=461) (actual time=0.015..0.053 rows=21.00 loops=1)
  Buffers: shared hit=24
  ->  Index Scan using repos_status_trending_idx on repos  (cost=0.42..18475.18 rows=95077 width=461) (actual time=0.014..0.049 rows=21.00 loops=1)
        Index Cond: (status = 'listed'::repo_status)
        Index Searches: 1
        Buffers: shared hit=24
Planning:
  Buffers: shared hit=120
Planning Time: 0.315 ms
Execution Time: 0.085 ms
```

Note: Drizzle's index `.desc()` emits `DESC NULLS LAST`, while `ORDER BY ... DESC`
defaults to `NULLS FIRST`. Before aligning the helpers to `DESC NULLS LAST`, the planner
ignored the index and used `Parallel Seq Scan` + top-N `Sort` (~58 ms on the same data).
Both columns are `NOT NULL`, so the result order is identical.

Other public-page query plans rely on the indexes listed in the query → index map;
`getUserTotals` filters by `user_id` through `point_events_user_id_created_at_idx`, and
leaderboard queries read the materialized views with their unique indexes.

## Migrations, seed, integration tests

- `pnpm db:generate` — generate SQL from schema changes with drizzle-kit. Review SQL by
  hand before committing; never edit an applied migration. Migration 0000 was
  hand-prepended with `CREATE EXTENSION IF NOT EXISTS citext` because drizzle-kit does not
  emit extension statements.
- `pnpm db:migrate` — applies migrations to `DATABASE_URL` (environment or `.env`).
  Migrations apply on an empty database and a second run is a no-op (tested).
- `pnpm db:seed` — deterministic seed with stable UUIDs derived from sha256 keys and
  `ON CONFLICT DO NOTHING`; safe to run repeatedly. Builds 20 users (admin, reviewer,
  banned), 15 repos (12 listed, 2 hidden, 1 removed), 200 issues spanning ratings
  100–3000 with every derived difficulty tier and emitted rating source (`ai` included;
  `calibrated` reserved), 61 claims exercising every status plus competing active claims
  on one issue, 45
  `point_events` (merged PRs, reverts, bonuses, adjustments, including negative points),
  6 submissions exercising every status, 4 decorations (all rarities), maintainers,
  7-day snapshots, job runs, cache rows and audit rows, then refreshes leaderboards.
  `pnpm db:seed --test` targets `TEST_DATABASE_URL` with the safety guard; the default
  targets `DATABASE_URL` and must never be run against the real dev DB by agents.
- Integration tests (`packages/db/src/*.integration.test.ts`) reset a separate test
  database before each test (`global-setup.ts` drops `drizzle` + `public` schemas and
  re-migrates), run serially, and cover: migrations from empty + second run no-op,
  upgrading the previous schema with legacy issues/claims backfilled by migration 0002
  and its new CHECK constraints, unique/check/partial-index constraint violations,
  `accounts` token columns absent and
  token values not stored, multiple active claims per issue allowed, duplicate
  `(user_id, pr_node_id, reason)` blocked with `ON CONFLICT DO NOTHING` proven, ledger
  append-only UPDATE/DELETE/TRUNCATE rejection, `updated_at` trigger, keyset pagination
  stability on ties and mid-pagination inserts, filters (language/topic/search/labels),
  materialized-view refresh and leaderboards (all-time and UTC monthly), issue rating
  filters (`minRating`/`maxRating`) alongside retained legacy points filters, and exact
  ledger totals. Destructive test helpers accept only handles opened by
  `openTestDatabase()` (tracked in a module-private `WeakSet`); a handle created directly
  with `createDb()` is rejected before any connection or SQL runs. The test database URL
  is resolved only from `TEST_DATABASE_URL` (env or git-ignored `.env.test.local`), with
  a guard refusing a missing URL or one that resolves to the same host/port/database as
  `DATABASE_URL` (Neon `-pooler` and direct hosts are treated as equal). Both
  `pnpm db:seed --test` and `pnpm db:explain` resolve their connection only through
  `resolveTestDatabaseUrl()` before creating a client or running any statement. See
  `docs/ENV.md`.
