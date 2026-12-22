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
- `0003_mentioned_files_count.sql` — adds nullable `issues.mentioned_files_count`
  (`NULL OR >= 0`), no backfill.
- `0004_issue_ratings_ai.sql` — makes AI the primary rating on the 500–2500
  step-10 scale: converts legacy manual difficulty to `rating_source = 'manual'`,
  clamps legacy ratings/points, drops `issues.difficulty`, `issues.difficulty_source`
  and `issues_state_difficulty_idx`, makes `claims.difficulty_at_claim` nullable for
  new claims, adds `rating_model`, `rating_prompt_version`, `rating_input_hash`
  (all-or-none CHECK) and `issues_state_rating_id_idx`, and widens the claim rating
  CHECK to accept legacy 100-step and new 10-step ratings.
- `0005_repo_review_rating_state.sql` — adds enums `repo_review_state`,
  `quality_gate_status` and `issue_rating_state`; adds review/approval/evidence/quality-gate
  columns to `repos` and `rating_state` (default `'rated'`) to `issues`; creates the
  durable `repo_ingestion_queue` outbox with its `set_updated_at()` trigger and partial
  pending index. Hand-edited to backfill before constraints: previously `listed` and
  `removed` repos become `approved` with `approved_at = COALESCE(listed_at, created_at,
  now())`, while `hidden` rows stay `pending`; existing issues stay `rated`. Adds review,
  approval-metadata, dismissal-reason, evidence-shape and FK constraints plus the new
  public/review indexes.
- `0006_claims_verification.sql` — adds `claims.resolved_pr_url`, `claims.resolved_pr_number`
  (`NULL OR > 0`) and `claims.status_reason` (`NULL OR non-empty`), plus
  `users.claims_checked_at`, `users.abuse_flagged_at` and `users.abuse_flag_reason` with a
  paired-null CHECK (`abuse_flagged_at` and `abuse_flag_reason` are either both null or both
  present) and a non-empty reason CHECK; adds `claims_user_claimed_at_idx`,
  `claims_status_claimed_at_idx`, `claims_status_updated_at_idx` and
  `users_claims_checked_at_idx`. No backfill (existing rows stay valid); the generated SQL
  was hand-edited only to remove a spurious drop/re-add of the unchanged
  `repos_review_metadata_check`.

- `0007_lethal_sage.sql` — adds enum `submission_check_state`, extends
  `submissions` with `submitter_declared_maintainer`, `check_state` (default
  `queued`), `facts`/`gates` JSONB (object/array CHECKs), `checked_at`,
  `check_error`, `curated_summary`, `difficulty_hint` and
  `difficulty_hint_issue_count` (`NULL OR > 0`), and creates the legacy delivery
  outbox table (later removed). Adds indexes
  `submissions_submitted_by_created_at_idx` and partial `submissions_check_queued_idx`.
  No backfill needed: existing submissions become `queued` checks with empty
  facts/gates; new columns are nullable/defaulted.
- `0013_far_dreadnoughts.sql` — drops the legacy delivery outbox, its status enum
  and the old user delivery-preference column; all notifications are in-app.
- `0014_sticky_payback.sql` — adds enum `admin_message_audience` (`all`, `user`),
  extends `notification_kind` with `welcome` and `admin_message`, creates
  `admin_messages`, adds nullable `submissions.project_name`,
  `submissions.wanted_support` and `submissions.decision_message` with non-empty
  CHECKs, grants web insert on `admin_messages`/`user_notifications` and adds the
  `submissions_notify_queued` AFTER INSERT trigger calling
  `pg_notify('submission_queued', NEW.id::text)` for pending+queued rows.
- `0015_fluffy_northstar.sql` — creates `analytics_page_views` (`id`, `path`,
  `visitor_hash`, `created_at`) with leading-slash and 64-lowercase-hex CHECKs,
  plus `(created_at DESC)` and `(visitor_hash, created_at)` indexes. Grants
  `SELECT, INSERT` to `osquest_web` only (no update/delete for either app role).

The typed query helpers in `packages/db/src/queries/` are the supported read/write API
for other packages (`listRepos`, `listIssues`, `getRepoWithIssues`, `getLeaderboard`,
`getUserTotals`, `refreshLeaderboards`, the admin review helpers `listReviewQueue`,
`getRepoForReview`, `approveRepo`, `dismissRepo`, `deferRepo`, `overrideRepo`,
`listRepoReviewAudit`, the claim helpers `startClaim`, `abandonClaim`, `listActiveClaimIssueIds`,
`listUserClaims`, and the worker verification helpers `listVerificationUsers`,
`listActiveClaimsForUser`, `markUserClaimsChecked`, `awardMergedClaim`, `rejectClaim`,
`expireStaleClaims`, `listReversalCandidates`, `reverseAwardForClaim`,
`listMergeEventsForAbuse` and `recordAbuseFlag`, plus Part 08 helpers
(`createSubmission`, `listUserSubmissions`, `listSubmissionQueue`, `getSubmissionCounts`,
`getSubmissionForReview`, `getSubmissionStatusForUser`, `claimSubmissionChecks`,
`completeSubmissionCheck`, `failSubmissionCheck`, `approveSubmission`,
`rejectSubmission`, `sendAdminMessage`, `listAdminMessages`,
`ensureWelcomeNotification`, `listLatestJobRuns`, `listFailedJobRuns`,
`listAbuseFlaggedUsers`, `banUser`, `unbanUser`, `setUserRole`, and the
first-party analytics helpers `recordPageView`, `getSiteActivity`). All inputs are validated with zod at the boundary and all
pagination is keyset (cursor) based. Public repo/issue queries only return
`review_state = 'approved' AND status = 'listed'` repos and publicly eligible issues
(`rating_state = 'rated'`, or `pending`/`rating_failed` strictly older than the 24h
provisional grace; `manual_review` is excluded).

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
    users ||--o{ user_notifications : "receives"
    users ||--o{ admin_messages : "sends"
    users ||--o{ admin_messages : "receives"
    users ||--o{ audit_log : "acts"
    users ||--o{ repo_ingestion_queue : "requests"

    repos ||--o{ repo_maintainers : "maintained by"
    repos ||--o{ repo_snapshots : "daily snapshots"
    repos ||--o{ issues : "has"
    repos ||--o| repo_ingestion_queue : "queued for ingestion"
    users ||--o{ repos : "reviews/approves"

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
        timestamptz claims_checked_at "nullable, verify-claims cursor"
        timestamptz abuse_flagged_at "nullable"
        text abuse_flag_reason "nullable, paired with abuse_flagged_at"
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
        repo_review_state review_state
        uuid approved_by FK
        timestamptz approved_at
        uuid reviewed_by FK
        timestamptz reviewed_at
        text review_reason
        timestamptz review_deferred_until
        jsonb discovery_evidence
        quality_gate_status quality_gate_status
        timestamptz listed_at
        timestamptz last_synced_at
        text sync_etag
        numeric trending_score
        tsvector search_vector
        timestamptz created_at
        timestamptz updated_at
    }

    repo_ingestion_queue {
        uuid repo_id PK
        text reason
        uuid requested_by FK
        timestamptz requested_at
        timestamptz processed_at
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
        issue_rating_state rating_state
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
        text resolved_pr_url "nullable"
        int resolved_pr_number "nullable, > 0"
        text status_reason "nullable, non-empty"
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
        text project_name "nullable, non-empty"
        text wanted_support "nullable, non-empty"
        text decision_message "nullable, non-empty"
        bool submitter_is_owner
        bool submitter_declared_maintainer
        submission_status status
        submission_check_state check_state
        jsonb facts
        jsonb gates
        timestamptz checked_at
        text check_error
        text reject_reason
        text curated_summary
        issue_difficulty difficulty_hint
        int difficulty_hint_issue_count "nullable, > 0"
        uuid reviewed_by FK
        timestamptz created_at
        timestamptz reviewed_at
        timestamptz updated_at
    }

    admin_messages {
        uuid id PK
        uuid sent_by FK
        admin_message_audience audience
        uuid target_user_id FK "nullable"
        text body
        timestamptz created_at
    }

    user_notifications {
        uuid id PK
        uuid user_id FK
        notification_kind kind
        text dedupe_key UK
        text title
        text body
        text href "nullable"
        jsonb payload
        timestamptz read_at "nullable"
        timestamptz created_at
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

- `leaderboard_all_time(user_id, total_points, event_count, last_event_at, reached_at)` sums all
  `point_events` per user with unique index on `user_id` and rank index
  `(total_points DESC, reached_at ASC NULLS LAST, user_id)`.
- `leaderboard_monthly(user_id, month, total_points, event_count, reached_at)` with unique
  index on `(user_id, month)`; `month` is the UTC calendar month start, with rank index
  `(month, total_points DESC, reached_at ASC NULLS LAST, user_id)`.
- `leaderboard_language(user_id, language, total_points, event_count, last_event_at, reached_at)`
  reads `point_events.meta->>'repoLanguage'` (falling back through claim -> issue -> repo
  `primary_language`), with unique index `(user_id, language)` and rank index
  `(language, total_points DESC, reached_at ASC NULLS LAST, user_id)`.
- `reached_at` is the earliest ledger row timestamp at which the user's running total reached
  the final total (fallback to last event), so ties break by who reached the score first.

### Gamification tables (migration 0008)

- `decorations` gains `kind decoration_kind` (`frame | badge | name_effect`, default
  `badge`); `users` gains `profile_public` boolean (default `true`). The legacy
  notification-preference column was dropped in migration 0013.
- `user_equipped_frames` (`user_id` PK/FK, `decoration_id` FK, timestamps) stores at most one
  frame per user. It does not enforce frame-kind ownership in SQL; `updateProfileSettings`
  validates ownership and kind in the same transaction.
- `user_equipped_badges` (`user_id`, `slot` PK; `slot` CHECK 1..3; unique `(user_id,
  decoration_id)`; composite FK `(user_id, decoration_id)` -> `user_decorations` cascade)
  stores equipped badges and rejects unowned badge rows at the database boundary. Both
  equipment tables have `set_updated_at()` triggers.
- `user_notifications` (`id`, `user_id` FK cascade, `kind notification_kind`
  (`points_awarded | decoration_unlocked | welcome | admin_message`), `dedupe_key`
  unique, non-empty `title`/`body` CHECKs, nullable `href`, `payload jsonb`, `read_at`,
  `created_at`) stores lightweight in-app notifications. Indexes: unique `dedupe_key`,
  unread `(user_id, created_at DESC, id DESC) WHERE read_at IS NULL`, and all
  `(user_id, created_at DESC, id DESC)`. Delivery is in-app only; welcome
  (`welcome:<userId>`), submission decisions
  (`submission_decision:<id>:approved|rejected`) and admin messages
  (`admin_message:<messageId>:<userId>`) are deduped by `dedupe_key`.

### Admin messages (migration 0014)

- `admin_messages` stores each broadcast or direct message: `sent_by` FK users
  restrict, `audience admin_message_audience` (`all | user`), nullable
  `target_user_id` FK users restrict, non-empty `body`. CHECK enforces
  `(audience='all' AND target_user_id IS NULL) OR (audience='user' AND
  target_user_id IS NOT NULL)`. Indexes: `(created_at DESC, id DESC)` for history
  and `(target_user_id, created_at DESC)` for direct-message lookups. `sendAdminMessage`
  fans out `admin_message` notifications to active (non-banned, non-deleted) users
  in the same transaction and writes `admin_message.sent` to `audit_log`.

## Conventions

- UUID primary keys (`gen_random_uuid()`), timestamptz stored in UTC, GitHub IDs are
  `bigint` in SQL and strings in JSON/TS (`mode: "bigint"`); never JS numbers.
- `citext` for logins, repo owner/name/full_name, issue author and submission names so
  lookups and uniqueness are case-insensitive.
- Every table has `created_at timestamptz NOT NULL DEFAULT now()`. Mutable tables also
  have `updated_at`; the `set_updated_at()` trigger (migration 0001) overwrites it on
  every UPDATE for: `users`, `accounts`, `sessions`, `repos`, `repo_maintainers`,
  `repo_snapshots`, `repo_ingestion_queue`, `issues`, `claims`, `submissions`,
  `decorations`, `job_runs`, `http_cache`, `ai_daily_usage`. `verification_tokens`,
  `point_events`, `user_decorations` and `audit_log` are
  insert-only/immutable and have no `updated_at`.
- Enums: `user_role`, `maintainer_source`, `repo_status`, `repo_review_state`
  (`pending | approved | dismissed`), `quality_gate_status` (`pass | fail | unknown`),
  `issue_state`, `issue_difficulty` (legacy claims only: `easy | medium | hard`),
  `issue_rating_source` (`heuristic | label | manual | ai | calibrated`; `calibrated`
  reserved), `issue_rating_state` (`pending | rated | rating_failed | manual_review`),
  `claim_status`, `point_reason`, `submission_status`,
  `decoration_rarity` (`common | rare | epic | legendary`), `decoration_kind`
  (`frame | badge | name_effect`), `notification_kind`
  (`points_awarded | decoration_unlocked | welcome | admin_message`),
  `admin_message_audience` (`all | user`), `job_status`.

## Constraints and why they exist

### `users`, `accounts`, `sessions`, `verification_tokens` (Auth.js)

- `users.github_id` unique: one MUGEN account per GitHub numeric ID.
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
  persisted (AGENTS.md rule 7). The Auth.js adapter in `apps/web` projects only
  `provider`, `providerAccountId`, `userId`, `type: "oauth"` and `scope` before calling
  `linkAccount`, dropping token fields; a schema test asserts the columns are absent and
  rows contain no token values.
- `accounts.user_id` and `sessions.user_id` cascade on user delete; `sessions.expires`
  is required.

### `repos`, `repo_ingestion_queue`, `repo_maintainers`, `repo_snapshots`

- `repos.github_id`, `node_id` and `full_name` are unique; `full_name`, `owner`, `name`
  are `citext` so `Acme/Widget` and `acme/widget` collide.
- `repos.stars`, `forks`, `open_issues_count` have `>= 0` checks; default `status` is
  `hidden` and default `review_state` is `pending` so unapproved/synced rows are never
  public by accident. `quality_gate_status` defaults to `unknown`; `discovery_evidence`
  defaults to `{}`.
- Check `status <> 'listed' OR listed_at IS NOT NULL`: a listed repo must record when it
  was listed (ordering/audit), while hidden/removed rows may have null `listed_at`.
- Check `repos_listed_review_state_check`: `status <> 'listed' OR review_state = 'approved'`
  — only approved repos can be listed.
- Check `repos_approval_metadata_check`: approved repos require `approved_at`; non-approved
  repos require both `approved_at` and `approved_by` to be `NULL`.
- Check `repos_review_metadata_check`: `reviewed_by` requires `reviewed_at` (a deleted
  reviewer's id is nulled while the timestamp stays as history).
- Checks `repos_review_reason_check` (a stored reason must be non-blank after trim) and
  `repos_dismissed_reason_check` (dismissed rows must have a non-blank reason);
  `repos_discovery_evidence_check` requires `discovery_evidence` to be a JSON object.
- `approved_by` and `reviewed_by` reference `users.id` with `ON DELETE SET NULL`.
- `trending_score` is `numeric(14,4) NOT NULL DEFAULT 0` (fixed precision for deterministic
  ordering; comes back as a string).
- `search_vector` is a generated stored `tsvector`:
  `to_tsvector('english', name)` weighted A, `description` B, `summary` C. Generated so it
  cannot drift from the source columns and needs no application writes.
- `topics` is `text[]` default `'{}'`.
- `repo_ingestion_queue` is the durable ingestion outbox: `repo_id` is the primary key
  (at most one outbox row per repo) with `ON DELETE CASCADE`; `requested_by` references
  `users.id` with `ON DELETE SET NULL`; `reason` must be non-blank; one row per repo is
  upserted on approval with `processed_at = NULL`, and `schedule-sync` stamps
  `processed_at` once per drain. `updated_at` is maintained by `set_updated_at()`.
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
  `rating_state` defaults to `rated`; `rating_reasons` is a JSONB array
  (`issues_rating_reasons_array_check`, default `'[]'`). `rating_state` is the
  publication/claim readiness flag: `rated` is publicly eligible immediately,
  `manual_review` is never eligible, and `pending`/`rating_failed` become eligible only
  after the strict 24h provisional grace (see `docs/RULES.md` §8).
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
- Claim writes go through `packages/db/src/queries/claims.ts`:
  `startClaim` (insert or reactivate an abandoned/expired row with freshly frozen
  rating/points; merged/rejected rows are never overwritten), `abandonClaim`
  (idempotent for an already abandoned claim) and `listActiveClaimIssueIds`. Each
  transaction locks the user row first and requires the repo to be approved+listed, so
  concurrent starts cannot exceed `MAX_ACTIVE_CLAIMS_PER_USER` (5), and share-locks the
  issue/repo rows while reading the current rating and listing state. The rating gate
  receives `issues.rating_state` and follows `claimRatingGate` (`docs/RULES.md` §5, §8).
  Idempotent on an already-active claim: the existing row is returned unchanged. No
  ledger rows are written here.
- Auth.js persistence helpers (`packages/db/src/queries/auth.ts`):
  `upsertGitHubUser` (keyed by `github_id`; tombstones a stale login held by another
  row and retries serialization/unique conflicts), `linkAccount` (strict allowlist
  schema; rejects OAuth token fields instead of ignoring them),
  `bootstrapAdminRole` (idempotently promotes a non-banned user whose stored GitHub ID is
  allow-listed to `admin`, never demoting or changing banned users), and session helpers
  `createAuthSession`/`getAuthSession`/`getAuthSessionAndUser`/`updateAuthSession`/
  `deleteAuthSession` (expired sessions and banned users resolve to signed out). These
  helpers are wired into `apps/web` through its Auth.js config/adapter
  (`apps/web/src/lib/auth-config.ts`, `auth-adapter.ts`) and the server-side
  `ADMIN_GITHUB_IDS` check in `lib/admin-access.ts`/`lib/admin-auth.ts`; the database
  stores only sessions and accounts without OAuth tokens.
- `difficulty_at_claim` (legacy, nullable for new claims), `rating_at_claim` and
  `points_at_claim` are not references — they are frozen copies taken at claim
  time, so later label/rating or points-policy changes never alter an existing
  claim (AGENTS.md rule 3). `points_at_claim >= 0` and
  `claims_rating_at_claim_check` accepts legacy ratings (100–3000 in steps of
  100) or new ratings (500–2500 in steps of 10). Legacy rows backfilled from the
  three-tier system keep their historical frozen points (10/30/80),
  `difficulty_at_claim` and `rating_at_claim` 600/1200/2000.
- Check `status <> 'merged' OR resolved_pr_node_id IS NOT NULL`: a merged claim must name
  the PR that resolved it. `resolved_pr_url`/`resolved_pr_number` are nullable (`NULL` or
  positive number) and recorded with the resolved PR; `status_reason` (`NULL` or non-empty)
  stores machine-readable rejection/expiry codes (`merged_by_unknown`,
  `stale_no_linked_pr`, or a core award block code) on `rejected`/`expired` claims only.
- Worker verification persistence (`packages/db/src/queries/claim-verification.ts`):
  `awardMergedClaim` locks the claim `FOR UPDATE`, re-checks active status/ban, sums the
  user's current UTC-month repo usage from `point_events`, calls core `awardForMergedPr`
  with frozen `points_at_claim`, inserts the `merged_pr` ledger row with
  `ON CONFLICT (user_id, pr_node_id, reason) DO NOTHING`, and marks the claim `merged` with
  resolved PR fields in the same transaction (conflict treated as `already_awarded`); a
  core block marks it `rejected` with the block code and an `audit_log` `claim.rejected` row
  and no ledger row. `rejectClaim` marks `rejected` with `merged_by_unknown` + audit.
  `expireStaleClaims` is one conditional UPDATE of `active` claims with
  `claimed_at <= now - 30 days` to `expired` (`stale_no_linked_pr`). `reverseAwardForClaim`
  locks the claim and inserts one negative `revert` ledger row for the original award's
  actual points (`ON CONFLICT DO NOTHING`, audit `claim.award_reversed`) without changing
  the claim's `merged` status. `listReversalCandidates` keyset-paginates `(updated_at DESC,
  id DESC)` merged claims updated within 60 days that have no `revert` row.
  `recordAbuseFlag` locks the user and accumulates distinct `;`-joined reasons in
  `users.abuse_flag_reason` while preserving the first `abuse_flagged_at` (audit
  `user.abuse_flagged`); it never bans.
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
- `check_state` defaults to `queued`; `facts` is always a JSON object and `gates` always
  a JSON array; `difficulty_hint_issue_count` is `NULL OR > 0`.
- `status='pending'` rows are created only after duplicate/pending-cap(3)/daily-cap(10)
  checks inside the transaction locking the submitting user; partial unique
  `submissions_pending_repo_url_key` and `submissions_submitted_by_created_at_idx` serve
  these checks. Approval requires `check_state='checked'` (enforced by the query helper
  under row lock); hard-check auto-rejection stores the specific ownership or
  private/missing message in `reject_reason`. Curator decisions store a required
  `decision_message` (5–2000 chars validation at the boundary; non-empty CHECK in SQL).
  `project_name`, `wanted_support` and `decision_message` are nullable for legacy rows.
- Migration 0014 adds the `submissions_notify_queued` AFTER INSERT trigger calling
  `pg_notify('submission_queued', NEW.id::text)` when `status='pending' AND
  check_state='queued'`; execute is revoked from `PUBLIC` and granted to
  `osquest_web` and `osquest_worker`.

### `decorations`, `user_decorations`

- `decorations.key` unique (stable slug for lookups/assets); `rarity` enum
  `common | rare | epic | legendary`; `asset_ref` text.
- `user_decorations` PK `(user_id, decoration_id)` prevents awarding the same decoration
  twice; both foreign keys cascade on delete; index on `decoration_id` supports reverse
  lookups.

### Discovery request queue (migration 0011)

- Enum `discovery_request_status` (`queued | running | completed | failed`).
- `repo_discovery_requests` (`id`, `requested_by` FK `users` restrict, `status`, `requested_at`,
  `result_limit` default 50 CHECK 1..50, `stats` jsonb object default `{}`, nullable
  `started_at`/`finished_at`, nullable non-empty `error_message`, timestamps, `updated_at`
  trigger) stores admin-triggered **Find repos** work. A lifecycle CHECK requires:
  `queued` (no timestamps/error), `running` (`started_at`, no finish/error), `completed`
  (both timestamps, no error), `failed` (both timestamps and error). Partial unique
  `repo_discovery_requests_single_active_idx` allows at most one active
  (`queued`/`running`) request; `repo_discovery_requests_queued_idx` serves oldest-first
  claims and `repo_discovery_requests_latest_idx` serves the latest lookup.
- `repo_discovery_request_items` (`request_id` FK requests cascade, `repo_id` FK repos
  cascade, `position` CHECK ≥1, `created_at`) links a request to candidate repos with
  PK `(request_id, repo_id)` and unique `(request_id, position)`. Items are immutable
  result references; candidate repo rows are brand-new `pending` + `hidden` records.
- Grants from migration 0010 roles: `osquest_web` has `SELECT, INSERT` on
  `repo_discovery_requests` and `SELECT` on `repo_discovery_request_items`;
  `osquest_worker` has `SELECT, UPDATE` on requests and `SELECT, INSERT` on items.
- Migration `0012_repo_discovery_notify.sql` adds `notify_repo_discovery_request_queued()`
  (`RETURNS trigger`, calls `pg_notify('repo_discovery_request_queued', NEW.id::text)`)
  and an `AFTER INSERT` row trigger `repo_discovery_requests_notify_queued` gated by
  `WHEN (NEW.status = 'queued')`. `EXECUTE` on the function is revoked from `PUBLIC` and
  granted to `osquest_web` and `osquest_worker`. Requeues (`UPDATE ... status='queued'`)
  do not fire the trigger, so GitHub rate-limit deferral is not bypassed.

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
  review pages. Admin review transitions write `repo.review_approved`,
  `repo.review_dismissed`, `repo.review_deferred` and `repo.review_overridden` rows (the
  last requires the reason in `meta`); overrides can flip a dismissed candidate back to
  approved (which queues an `admin_override` outbox row).

## Indexes and query → index map

| Index | Definition | Serves |
| --- | --- | --- |
| `repos_github_id_key`, `repos_node_id_key`, `repos_full_name_key` | unique btree | Sync upserts by GitHub ID/node ID; repo lookup by full name; case-insensitive `full_name`. |
| `repos_status_trending_idx` | `(status, trending_score DESC NULLS LAST, id DESC NULLS LAST)` | Legacy status-only index retained in the schema; public `listRepos` now also filters on `review_state` and uses `repos_review_status_trending_idx`. |
| `repos_review_status_trending_idx` | `(review_state, status, trending_score DESC NULLS LAST, id DESC NULLS LAST)` | Default public catalog `listRepos`: `WHERE review_state = 'approved' AND status = 'listed' ORDER BY trending_score DESC NULLS LAST, id DESC NULLS LAST LIMIT n`. Equality on both leading columns plus matching order gives a no-sort index scan. |
| `repos_review_state_pushed_idx` | `(review_state, pushed_at DESC NULLS LAST, full_name)` | Admin review queue `listReviewQueue` keyset order by `review_state`, `pushed_at DESC NULLS LAST`, `full_name ASC`. |
| `repos_primary_language_idx` | `(primary_language)` | Language filter / future language facets. With the default catalog order, the planner may still walk `repos_review_status_trending_idx` and filter by language; this index supports language-first lookups. |
| `repos_topics_gin_idx` | GIN `(topics)` | `listRepos({ topic })` (`topics @> ARRAY[$1]`). |
| `repos_search_vector_gin_idx` | GIN `(search_vector)` | `listRepos({ search })` (`search_vector @@ websearch_to_tsquery('english', $1)`). |
| `issues_github_updated_at_idx` | `(github_updated_at DESC NULLS LAST, id DESC NULLS LAST)` | `listIssues` default ordering `ORDER BY github_updated_at DESC NULLS LAST, id DESC NULLS LAST` and keyset cursor predicate. |
| `issues_repo_state_idx` | `(repo_id, state)` | Repo detail issue lists filtered by repo (and optionally state). |
| `issues_state_rating_idx` | `(state, rating)` | Open/rating-range issue filters (`minRating`/`maxRating`) across repos. |
| `issues_state_rating_id_idx` | `(state, rating, id)` | `sort=rating` keyset pagination (rating DESC, id DESC) across repos. |
| `issues_rating_state_idx` | `(rating_state, repo_id)` | Public issue eligibility filter and repo-scoped issue visibility (`rating_state` + owning repo). |
| `issues_labels_gin_idx` | GIN `(labels)` | `listIssues({ label })` (`labels @> ARRAY[$1]`). |
| `repo_ingestion_queue_pending_idx` | partial `(requested_at, repo_id) WHERE processed_at IS NULL` | Drains pending approval outbox rows in `schedule-sync` ordered by `(requested_at, repo_id)`. |
| `claims_user_status_idx` | `(user_id, status)` | A user's active/merged claims (profile, claim checks). |
| `claims_user_claimed_at_idx` | `(user_id, claimed_at, id)` | Keyset-paginated "My claims" `listUserClaims` (`claimed_at DESC, id DESC`, optional status filter). |
| `claims_issue_id_idx` | `(issue_id)` | Claims for an issue (verification/winner resolution). |
| `claims_status_claimed_at_idx` | `(status, claimed_at)` | `claims_checked_at` selection/expiry: active claims claimed since a cutoff, expired/active counts. |
| `claims_status_updated_at_idx` | `(status, updated_at)` | `listReversalCandidates`: merged claims updated within the 60-day recheck window ordered `(updated_at DESC, id DESC)`. |
| `users_claims_checked_at_idx` | `(claims_checked_at)` | `listVerificationUsers` rotation ordered `claims_checked_at ASC NULLS FIRST` (userId tiebreak). |
| `point_events_user_id_created_at_idx` | `(user_id, created_at)` | `getUserTotals(userId)`: per-user all-time sum and current-UTC-month `FILTER`; also per-user ledger history. |
| `point_events_user_id_pr_node_id_reason_key` | unique btree | Idempotent award/ON CONFLICT target on `(user_id, pr_node_id, reason)`. |
| `point_events_created_at_idx` | `(created_at)` | Global ledger/monthly aggregates and ordering. |
| `leaderboard_all_time` unique index | unique btree `(user_id)` | Required for `REFRESH MATERIALIZED VIEW CONCURRENTLY`; also joins to `users`. |
| `leaderboard_monthly` unique index | unique btree `(user_id, month)` | Required for concurrent refresh and month lookups in `getLeaderboard(period=monthly)`. |
| `submissions_pending_repo_url_key` | unique partial `(lower(repo_url)) WHERE status='pending'` | Blocks duplicate pending submissions case-insensitively. |
| `submissions_status_created_at_idx` | `(status, created_at)` | Pending/review queue ordered by age. |
| `submissions_submitted_by_created_at_idx` | `(submitted_by, created_at DESC, id DESC)` | User's "My submissions" keyset list and rolling-24h daily cap check. |
| `submissions_check_queued_idx` | partial `(created_at, id) WHERE check_state='queued'` | Worker `claimSubmissionChecks` oldest-first queued checks. |
| `admin_messages_created_at_idx` | `(created_at DESC NULLS LAST, id DESC NULLS LAST)` | Admin messages history newest-first. |
| `admin_messages_target_user_idx` | `(target_user_id, created_at DESC NULLS LAST)` | Direct-message history for one member. |
| `accounts_user_id_idx`, `sessions_user_id_idx` | btree `(user_id)` | Auth.js lookups/cleanup by user. |
| `job_runs_name_started_at_idx` | `(name, started_at DESC NULLS LAST)` | Latest job run per job name. |
| `audit_log_created_at_idx` | `(created_at DESC NULLS LAST)` | Recent audit pages. |
| `repo_discovery_requests_single_active_idx` | partial unique `((status IN ('queued','running'))) WHERE status IN ('queued','running')` | At most one active discovery request; `createOrGetDiscoveryRequest` `ON CONFLICT DO NOTHING` reuses the active row. |
| `repo_discovery_requests_queued_idx` | partial `(requested_at, id) WHERE status='queued'` | `claimDiscoveryRequest` oldest-first claim with `FOR UPDATE SKIP LOCKED`. |
| `repo_discovery_requests_latest_idx` | `(created_at DESC NULLS LAST, id DESC NULLS LAST)` | `getLatestDiscoveryRequest` newest-first lookup for `/admin` and the status API. |
| `repo_discovery_request_items_pkey`, `repo_discovery_request_items_position_key` | PK `(request_id, repo_id)`; unique `(request_id, position)` | Per-request candidate listing ordered by `position`; immutable item insertion. `listReviewQueue({ excludeDiscoveryRequestId })` probes the PK via `NOT EXISTS (... WHERE request_id = $id AND repo_id = repos.id)` to keep the latest discovery batch out of the pending queue (rendered once in Find repos). |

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
- `refreshLeaderboards()` runs `REFRESH MATERIALIZED VIEW CONCURRENTLY` for all three views
  (concurrent refresh needs the unique indexes above).
- `getLeaderboard` joins `users` to filter out users with `banned_at IS NOT NULL` or
  `abuse_flagged_at IS NOT NULL`, computes absolute ranks in SQL with
  `ROW_NUMBER() OVER (ORDER BY total_points DESC, reached_at ASC NULLS LAST, lower(login) ASC)`
  and returns `login`/`avatar_url`. `period=monthly` defaults to the current UTC month and
  accepts `month=YYYY-MM`; `period=language` requires a `language` (validated, max 64).
- Keyset pagination uses an opaque base64 JSON cursor `{p,r,l}` (points, reached_at or empty
  string, login) and resumes strictly after that tuple. `startAtUserId` is an inclusive
  alternative to `cursor` (used by "jump to me") that starts the page at the user's row with
  no OFFSET. `getLeaderboardPosition` returns the absolute SQL rank for the current user, and
  `listLeaderboardLanguages` returns distinct languages with user counts.
- Banned and abuse-flagged users are excluded from all three boards; points totals are
  derived from the append-only ledger and remain bigint strings.

## EXPLAIN: catalog query on 100,000 repos

Run manually with `pnpm db:explain` (`packages/db/scripts/explain-catalog.ts`). It resolves
only `TEST_DATABASE_URL` (guard applies), resets the test database schema, applies
migrations, inserts 100,000 repos (95,000 `approved` + `listed`, 5,000 `pending` +
`hidden`, varied languages and trending scores), runs `ANALYZE repos`, and
`EXPLAIN (ANALYZE, BUFFERS)`s the SQL shape of `listRepos()` with default inputs
(`limit 20` → `LIMIT 21`), filtered by the public visibility gate
`review_state = 'approved' AND status = 'listed'`. It fails if the plan does not use
`repos_review_status_trending_idx` or includes a sequential scan on `repos`. Not part of
`pnpm test`.

Current query shape (gated catalog):

```sql
select "id", "github_id", "node_id", "owner", "name", "full_name", "description",
       "summary", "primary_language", "topics", "license_spdx", "stars", "forks",
       "open_issues_count", "pushed_at", "github_created_at", "default_branch",
       "is_archived", "is_fork", "status", "review_state", "listed_at", "last_synced_at",
       "sync_etag", "trending_score", "search_vector", "created_at", "updated_at"
from "repos"
where "repos"."review_state" = 'approved' and "repos"."status" = 'listed'
order by "repos"."trending_score" desc nulls last, "repos"."id" desc nulls last
limit $1
```

`repos_review_status_trending_idx` on `(review_state, status, trending_score DESC NULLS
LAST, id DESC NULLS LAST)` matches both equality predicates and the full ordering, so the
planner can walk the index in output order without a sort.

Captured 2026-12-16 against the hosted Neon test database (before migration 0005; the
pre-gate query filtered only `status = 'listed'` and used `repos_status_trending_idx`):

```sql
select ... from "repos"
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
Both columns are `NOT NULL`, so the result order is identical. After migration 0005 the
public predicate adds `review_state = 'approved'`; the updated explain script asserts the
new composite index instead. Public issue listings additionally apply the approved+listed
repo gate and the issue `rating_state`/24h grace eligibility predicate; the
`issues_rating_state_idx` and repo review indexes support those filters.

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
  banned), 15 repos (12 listed approved, 2 hidden pending candidates with discovery
  evidence, 1 removed approved; all quality gate `pass`), 200 issues spanning ratings
  500–2500 in step-10 across every emitted rating source (`ai` included; `calibrated`
  reserved) all with `rating_state = 'rated'`, 61 claims exercising every status plus
  competing active claims on one issue, 45
  `point_events` (merged PRs, reverts, bonuses, adjustments, including negative points),
  6 submissions exercising every status, 15 decorations (all kinds/rarities), owned/equipped
  decorations for the first 10 users, seeded in-app notifications, maintainers,
  7-day snapshots, job runs, cache rows and audit rows, then refreshes leaderboards.
  `pnpm db:seed --test` targets `TEST_DATABASE_URL` with the safety guard; the default
  targets `DATABASE_URL` and must never be run against the real dev DB by agents.
- Integration tests (`packages/db/src/*.integration.test.ts`) reset a separate test
  database before each test (`global-setup.ts` drops `drizzle` + `public` schemas and
  re-migrates), run serially, and cover: migrations from empty + second run no-op,
  upgrading previous schemas with legacy issues/claims backfilled by migration 0002 and
  0004, upgrading 0004 → 0005 with repo review/approval backfill (`listed`/`removed` →
  approved, `hidden` → pending) and existing issues defaulted to `rated`, upgrading
  0005 → 0006 preserving existing claims/users while adding the new columns/checks/indexes
  and enforcing the abuse paired-null/non-empty and PR number/status-reason checks,
  upgrading 0006 → 0007 preserving existing submissions/rows while adding check state,
  facts/gates JSON checks and indexes, migration 0013 dropping the legacy
  delivery outbox and preference toggle, and migration 0014 adding `admin_messages`, `notification_kind` values and
  submission fields/trigger; submission integration coverage
  (`submissions.integration.test.ts`) checks duplicate/pending/daily limits,
  enqueue/complete/fail checks, approval gating on `checked`, idempotent
  approve/reject with a required decision message and single audit/ingestion/notification
  rows, admin message fan-out/audit idempotency, welcome notification dedupe,
  admin system role/ban idempotency and abuse/job-run listings,
  unique/check/partial-index constraint violations (including review/approval checks,
  outbox reason check and cascade, rating-state and discovery-evidence shape), `accounts`
  token columns absent and no token values stored, review queue keyset ordering and audit
  trail, approve/dismiss/defer/override transitions and outbox queueing, public query
  no-leak guarantees (non-approved/unlisted repos and `manual_review`/fresh `pending`/
  `rating_failed` issues hidden, grace boundary included), auth/claims integration
  (`claim-verification.integration.test.ts` covers concurrent verifies emitting exactly
  one ledger row, frozen points surviving issue edits, core-block rejection with audit,
  ban recheck, expiry/reversal/abuse idempotency and reruns), multiple active claims per
  issue allowed, duplicate `(user_id, pr_node_id, reason)` blocked with
  `ON CONFLICT DO NOTHING` proven, ledger append-only UPDATE/DELETE/TRUNCATE rejection,
  `updated_at` trigger, keyset pagination stability on ties and mid-pagination inserts,
  filters (language/topic/search/labels), materialized-view refresh and leaderboards
  (all-time and UTC monthly), issue rating filters (`minRating`/`maxRating`) alongside
  retained legacy points filters, and exact ledger totals. Destructive test helpers accept
  only handles opened by
  `openTestDatabase()` (tracked in a module-private `WeakSet`); a handle created directly
  with `createDb()` is rejected before any connection or SQL runs. The test database URL
  is resolved only from `TEST_DATABASE_URL` (env or git-ignored `.env.test.local`), with
  a guard refusing a missing URL or one that resolves to the same host/port/database as
  `DATABASE_URL` (Neon `-pooler` and direct hosts are treated as equal). Both
  `pnpm db:seed --test` and `pnpm db:explain` resolve their connection only through
  `resolveTestDatabaseUrl()` before creating a client or running any statement. Admin
  discovery coverage (`discovery.integration.test.ts`): migration `0011` table/enum/
  trigger/grants and lifecycle/position constraints, single-active reuse including
  concurrent insert races, oldest-first `FOR UPDATE SKIP LOCKED` claims, completion
  storing only brand-new candidates up to `result_limit` with items/stats,
  failure/requeue/stale-expiry transitions and rerun idempotency. See `docs/ENV.md`.
