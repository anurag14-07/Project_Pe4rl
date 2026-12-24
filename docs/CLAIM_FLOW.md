# Claim flow, verification, awards and reversals

Part 07 implements the core product loop: a visitor signs in with GitHub,
records a claim on an open issue, the worker polls merged PRs authored by the
contributor, and credits the frozen point value exactly once when a qualifying
PR closes the issue. This document records the transaction boundaries, race
analysis, HTTP/auth boundaries, qualification rules, status transitions and
the account-deletion design.

Related docs: [`docs/RULES.md`](RULES.md) (pure rules), [`docs/SCHEMA.md`](SCHEMA.md)
(tables/constraints), [`docs/WORKER.md`](WORKER.md) (schedules/jobs),
[`docs/DECISIONS.md`](DECISIONS.md) (decision records 70+),
[`docs/GITHUB_API_NOTES.md`](GITHUB_API_NOTES.md) (GitHub REST/GraphQL calls).

## Sequence diagram

```mermaid
sequenceDiagram
    autonumber
    actor Visitor
    participant Web as apps/web (Next.js routes + Auth.js)
    participant DB as PostgreSQL (via @osquest/db)
    participant Worker as apps/worker (pg-boss)
    participant GH as GitHub API (worker tokens only)
    participant Issue as github.com issue page

    Visitor->>Web: GET /api/claims/start?issue=<uuid>
    Web->>Web: rate-limit per IP; fresh session lookup (getClaimActor)
    alt signed out
        Web-->>Visitor: 303 /login?callbackUrl=/api/claims/start?issue=<uuid>
        Visitor->>Web: POST sign-in server action
        Web-->>Visitor: redirect to GitHub OAuth (scope read:user)
        Visitor->>Web: GET /auth/callback/github
        Web->>DB: upsert users by github_id, create database session
        Web-->>Visitor: redirect to validated same-origin callbackUrl
        Visitor->>Web: GET /api/claims/start?issue=<uuid> (signed in)
    end
    Web->>DB: startClaim transaction (lock user row; share-lock issue+repo; validate open, approved+listed, rating gate, <= 5 active; insert/reactivate claim with frozen rating_at_claim/points_at_claim)
    DB-->>Web: committed claim + stored GitHub issue URL
    Web-->>Visitor: 303 to stored https://github.com/.../issues/N (only after commit)

    loop verify-claims every 10 min + fast lane every 2 min (claims < 24h old)
        Worker->>DB: listVerificationUsers (non-banned, active claims, oldest claims_checked_at first)
        Worker->>GH: userMergedPullRequests(login, mergedSince = earliest active claim)
        GH-->>Worker: merged PRs with closingIssuesReferences, mergedBy, additions/deletions, testsTouched
        Worker->>Worker: @osquest/core selectQualifyingMergedPr
        alt qualifying PR has no mergedBy login
            Worker->>DB: rejectClaim (status=rejected, reason=merged_by_unknown, audit claim.rejected)
        else qualifying PR with mergedBy
            Worker->>DB: awardMergedClaim transaction (lock claim FOR UPDATE; core awardForMergedPr from frozen points; insert point_events ON CONFLICT DO NOTHING; status=merged + resolved PR; blocked -> rejected + audit)
            Worker->>DB: abuse hooks (listMergeEventsForAbuse -> detectReciprocalPairs / isBurstFarming -> recordAbuseFlag, audit user.abuse_flagged, never auto-ban)
        end
        Worker->>DB: markUserClaimsChecked(claims_checked_at = now)
    end

    loop expire-claims hourly
        Worker->>DB: expireStaleClaims (active AND claimed_at <= now - 30 days -> expired, stale_no_linked_pr)
    end

    loop detect-reversals daily
        Worker->>DB: listReversalCandidates (merged claims updated in last 60 days without a revert row)
        Worker->>GH: getIssueState / getPullRequestState / detectRevertPullRequest
        GH-->>Worker: reopened issue, closed/unmerged PR and revert timeline facts
        Worker->>DB: reverseAwardForClaim transaction (lock claim; insert negative point_events reason=revert ON CONFLICT DO NOTHING; audit claim.award_reversed)
    end

    Visitor->>Issue: lands on the stored GitHub issue URL
```

## Web endpoints and security boundary

| Route | Method | Purpose | Boundary checks | Result |
| --- | --- | --- | --- | --- |
| `/auth/[...nextauth]` | GET/POST | Auth.js GitHub OAuth with database sessions | `AUTH_SECRET`, GitHub provider, scope `read:user`, string userinfo endpoint `https://api.github.com/user`, zod profile validation, `resolveAuthRedirect` same-origin `redirect` callback, `signIn` refuses banned users, adapter drops all OAuth token fields | Session cookie (`httpOnly`, `secure`, `sameSite=lax` from Auth.js); no token persisted |
| `/login` | GET | Login interstitial preserving claim intent | `callbackUrl` validated by `normalizeInternalCallbackUrl`/`safeCallbackUrl` (relative same-origin path only; no absolute external, protocol-relative, backslash, encoded leading slash or non-http(s) schemes); falls back to `/dashboard` | Sign-in form posting a server action |
| `/api/claims/start` | GET | Browser claim entry preserving intent | `issue` query must be UUID; per-IP + per-user fixed-window rate limits; fresh DB identity; signed-out -> `/login` with `callbackUrl=/api/claims/start?issue=...`; banned -> `/dashboard?claim_error=banned` | 303 to `https://github.com/{owner}/{repo}/issues/{number}` only after `startClaim` commits (URL re-validated with `isAllowedGitHubIssueUrl`); failures redirect to `/dashboard?claim_error=<code>` |
| `/api/claims` | POST | JSON claim start `{ issueId }` | Strict same-origin JSON POST check (canonical `Origin` = `Host` and request origin or `SITE_URL`, `Sec-Fetch-Site` absent/`same-origin`, `Content-Type: application/json`); bounded body 4096 bytes; zod strict body; fresh DB identity; per-IP then per-user rate limit | 200 `{ ok: true, claim, issueUrl, ... }` or typed 4xx; idempotent for an active claim; never trusts a user id from the body |
| `/api/claims/abandon` | POST | JSON abandon `{ issueId }` | Same same-origin/CSRF, body, identity and rate-limit checks | 200 on abandoned/already abandoned; 404/409 mapped from typed DB result |
| `/dashboard` | GET | "Dashboard" claims tracker with status tabs and keyset pagination | Fresh DB identity (signed-out sees sign-in prompt, banned sees refusal); page/cursor/status params zod-validated; only the session user's rows | Server-rendered active/merged/expired/rejected cards with frozen points/rating, PR link only when allowed GitHub PR URL, status reasons, abandon button for active claims |
| `/claims` | GET | Compatibility redirect to `/dashboard` | `status`/`cursor`/`claim_error` validated by zod; unknown params dropped | 308 permanent redirect to `/dashboard` preserving recognized params |

Security notes:

- Auth.js uses **database sessions** (`session.strategy = "database"`) rather
  than stateless JWTs so sign-out/ban/session revocation is immediate and the
  database is the source of truth. `getClaimActor` reloads the user row on every
  request and fails closed for missing/banned users; `admin-access` does the same
  for admins.
- `accounts` has no token columns; the adapter's `linkAccount` allowlists
  `provider`, `providerAccountId`, `userId`, `type: "oauth"` and `scope` and
  rejects token fields. Auth.js logging is limited to safe warning codes/error
  names (no debug logging).
- CSRF on mutating claim routes is enforced by strict same-origin JSON
  validation (no cookies-only form acceptance, no `text/plain` bodies), plus
  Auth.js `SameSite=Lax` cookies. `GET /api/claims/start` is a navigation
  endpoint that only creates a claim for the authenticated user's session on
  their explicit click and redirects after commit; it is rate-limited and does
  not accept a user id.
- Error responses never echo secrets or internal details; logs contain route
  names and error class names only.
- Claim endpoints never call the GitHub API. The only GitHub navigation is the
  browser landing on the stored issue URL after commit.

### Rate limits

Postgres-backed fixed-window limiter (`apps/web/src/lib/rate-limit.ts` and
`packages/db/src/queries/rate-limit.ts`, migration `0009`). Buckets live in
`rate_limit_buckets`, so limits are shared across all serverless instances. The
bucket key is `<scope>:<sha256(identifier).slice(0, 32)>`; raw IP addresses and
user ids are not stored.

| Action | Per user (60 s unless noted) | Per IP |
| --- | --- | --- |
| Claim start (`GET /api/claims/start`, `POST /api/claims`) | 10 | 30 (60 s) |
| Abandon (`POST /api/claims/abandon`) | 20 | 60 (60 s) |
| Submission (`POST /api/submissions`) | 10 (1 h) | 30 (1 h) |
| Notification read (`GET /api/notifications`) | 120 | not checked |
| Notification write (`POST /api/notifications`) | 60 | 120 (60 s) |
| Account export (`GET /api/account/export`) | 5 (1 h) | 20 (1 h) |
| Account delete (`POST /api/account/delete` and settings action) | 3 (1 h) | 10 (1 h) |
| Admin mutations (`POST /api/admin/review`, `/api/admin/submissions`, `/api/admin/system`) | 60 | 120 (60 s) |
| Revalidate (`POST /api/revalidate`) | not authenticated | 60 (60 s) |

The IP is the first `x-forwarded-for` entry (bounded to 64 chars) or
`x-real-ip`, else a shared `"unknown"` bucket so missing headers cannot bypass
the IP cap. IP is checked before user on routes with both. Denied (`429`)
responses carry `Retry-After`; denied hits do not extend the fixed window.
Database constraints and the active-claim transaction remain authoritative.
`RATE_LIMITS` in `packages/db` is the single policy table; new write routes must
add a bucket and a test in `apps/web/src/lib/rate-limit.test.ts`.

## Claim status transitions

Claim rows start only on `active` creation/reactivation; every lifecycle change
is a status update plus optional frozen/resolved fields. `status_reason` is only
written on `rejected`/`expired` and never silently dropped.

| From | Trigger (actor) | To | Fields / ledger effect | Reason / audit |
| --- | --- | --- | --- | --- |
| *(none)* | `startClaim` (web claim endpoint) | `active` | Insert with `rating_at_claim` and `points_at_claim` copied from the issue row and `points_at_claim = rating_at_claim / 10`; `claimed_at = now`; `difficulty_at_claim = NULL`; `resolved_pr_* = NULL`; `status_reason = NULL`. Requires non-banned user, open issue, approved+listed repo, rating gate pass, `< 5` other active claims. No ledger row. | None |
| `abandoned` | `startClaim` | `active` | Same row reactivated: re-freezes current issue rating/points, resets `claimed_at = now`, clears `resolved_pr_*` and `status_reason`. Requires same checks as creation (including active-claim limit). | None |
| `expired` | `startClaim` | `active` | Same reactivation as `abandoned` (re-freezes current rating/points and resets `claimed_at`). | None |
| `active` | `startClaim` (repeat) | `active` | Idempotent: existing row returned unchanged, no re-freeze, after checking user ban, issue open and repo approved+listed. | None |
| `active` | `abandonClaim` (web abandon endpoint) | `abandoned` | Frozen rating/points and `claimed_at` unchanged; `resolved_pr_*` unchanged; no ledger row. | None |
| `abandoned` | `abandonClaim` (repeat) | `abandoned` | Idempotent (`already_abandoned`). | None |
| `active` | `verify-claims` → `awardMergedClaim` (success) | `merged` | One `point_events` row `reason = 'merged_pr'`, points from `awardForMergedPr` using frozen `points_at_claim`; `resolved_pr_node_id/url/number` set; `status_reason = NULL`. Conflict on unique `(user_id, pr_node_id, reason)` treated as success and claim marked merged. | Award reasons and facts (`prAuthor`, `mergedBy`, `mergedAt`, monthly usage, `reasons`) in `point_events.meta`; no separate audit row on success |
| `active` | `verify-claims` → `awardMergedClaim` (core block) | `rejected` | No ledger row; `resolved_pr_*` set to the blocking PR; `status_reason` = core block code (`AUTHOR_IS_OWNER`, `AUTHOR_IS_MAINTAINER`, `SELF_MERGED`, `REPO_TOO_YOUNG`, `REPO_TOO_SMALL`, `MONTHLY_REPO_CAP_REACHED`). | `audit_log` `claim.rejected` with `reasonCode`, `reasons`, PR and claim ids |
| `active` | `verify-claims` → `rejectClaim` (`mergedBy` unknown) | `rejected` | No ledger row; `resolved_pr_*` set; `status_reason = 'merged_by_unknown'` (`CLAIM_REJECTED_MERGED_BY_UNKNOWN`). | `audit_log` `claim.rejected` with reasons |
| `active` | `expire-claims` → `expireStaleClaims` | `expired` | Conditional update `status = 'active' AND claimed_at <= now - 30 days`; `status_reason = 'stale_no_linked_pr'` (`CLAIM_EXPIRED_REASON`); frozen values unchanged; no ledger row. | Reason in `claims.status_reason` |
| `merged` | `detect-reversals` → `reverseAwardForClaim` | `merged` (unchanged) | One new negative `point_events` row `reason = 'revert'`, points = `-abs(original merged_pr points)` (never the frozen claim value; original event never mutated), `ON CONFLICT DO NOTHING`; `resolved_pr_*` stays. Reversal is idempotent. | `point_events.meta` with `cause`, original event id/reason/points; `audit_log` `claim.award_reversed` |
| `merged` | `startClaim` / `abandonClaim` | `merged` (refused) | `duplicate_inactive` / `conflict`; no mutation. | None |
| `rejected` | `startClaim` / `abandonClaim` | `rejected` (refused) | `duplicate_inactive` / `conflict`; a user cannot re-claim the same issue row after rejection. | None |

Terminal rows (`merged`, `rejected`) are never overwritten into another status;
`expired` and `abandoned` rows can only become `active` via reactivation in
`startClaim`. Claim creation for a different user on the same issue is
independent (several active claims per issue are allowed; first qualifying
merged PR per claim awards that user).

## PR qualification rules

Implemented in `packages/core/src/qualification.ts` and consumed by
`verify-claims`:

A merged PR qualifies for a claim only when **all** hold:

1. It is merged (the GraphQL query only returns merged PRs; `mergedAt` is
   required).
2. Author login equals the claimant's login (trimmed, case-insensitive; a
   deleted-account author is not a match).
3. Its `closingIssuesReferences` includes the claimed issue number in the
   claimed repository. **Documented fallback:** GitHub can omit the repository
   on a closing reference (`repoFullName: null`). Because the PR itself must be
   in the claimed repository, a null closing-reference repository is treated as
   the PR's repository, which must equal the claimed repository. A non-null
   different repository never matches even if the issue number collides.
4. It was merged at or after the claim time (`mergedAt >= claimedAt`).
5. The PR repository equals the claimed issue's repository (case-insensitive).

Every failing rule is reported in `reasons`. When several PRs qualify, the
earliest `mergedAt` wins; ties are broken by node id for deterministic reruns.
`testsTouched: "unknown"` is treated as false (no test bonus), matching
`docs/GITHUB_API_NOTES.md`.

A qualifying PR with no `mergedBy` login is rejected (`merged_by_unknown`)
because the merger cannot be checked against core's anti-self-merge and
maintainer rules. `verify-claims` records per-user failures in
`job_runs.stats.errors` and continues with the rest of the batch; rate-limit
signals bubble up so the runner defers the job.

## Award transaction and anti-abuse hooks

`awardMergedClaim` (in `packages/db/src/queries/claim-verification.ts`):

1. Lock the claim row `FOR UPDATE`.
2. If already `merged` with the same resolved PR (or an existing `merged_pr`
   ledger event), return `already_awarded`; other non-active statuses return
   `claim_not_active`.
3. Re-read the user: banned users return `user_banned` (no award).
4. Load issue/repo/maintainers; compute this UTC calendar month's already
   awarded points for this user in this repo from `point_events` joined through
   claims/issues (negative rows included as written; `COALESCE(..., 0)`).
5. Call `@osquest/core` `awardForMergedPr` with frozen `points_at_claim`,
   PR additions/deletions, `touchesTests = testsTouched === "yes"`,
   author/merger/owner/maintainers, repo stars, repo age days, monthly usage.
6. If core blocks: update claim `status = 'rejected'`, `status_reason = code`,
   resolved PR fields, and insert `audit_log` `claim.rejected`; no ledger row.
7. Otherwise insert `point_events` with `ON CONFLICT (user_id, pr_node_id,
   reason) DO NOTHING`. If inserted (or on unique conflict) mark claim
   `status = 'merged'` with resolved PR fields in the same transaction; a
   conflict is success (`already_awarded`). The ledger row stores metadata used
   by abuse checks and audits (`prAuthor`, `mergedBy`, `mergedAt`,
   `pointsAtClaim`, monthly usage before, `reasons`).

After at least one award for a user in a run, `verify-claims` loads the user's
merged-PR events in the anti-abuse lookback (90 days) and runs core
`detectReciprocalPairs` (both directions ≥ 2 merges, case-insensitive, ignoring
self-merges) and `isBurstFarming` (≥ 5 merges for a user in the inclusive 24 h
window). A hit calls `recordAbuseFlag`, which locks the user row, appends the
distinct reason (`reciprocal_merges` / `burst_farming`) to
`users.abuse_flag_reason` (joined by `;`, preserving the first
`abuse_flagged_at`), and inserts `audit_log` `user.abuse_flagged` with details
in the same transaction. It **never bans**; an admin reviews flagged users.

## Expiry

`expire-claims` runs hourly and executes one conditional UPDATE:
`status = 'active' AND claimed_at <= now - CLAIM_EXPIRY_MS (30 days)` becomes
`expired` with `status_reason = 'stale_no_linked_pr'`. The cutoff is inclusive
(`<=`). Rerunning updates zero rows. Expired claims can later be reactivated by
a fresh claim start (re-freezing current issue rating/points and resetting
`claimed_at`).

## Reversals

`detect-reversals` runs daily and walks merged claims whose `updated_at` is
within `REVERSAL_RECHECK_DAYS` (60 days) and which have no `revert` ledger row
for the resolved PR, keyset-paginated by `(updated_at DESC, id DESC)`.

For each candidate, it checks in this order:

1. GitHub issue state `open` → cause `reopened` (no PR state call needed).
2. Otherwise GitHub PR state: not merged or not closed → cause `force_closed`.
3. Otherwise timeline scan for a merged revert PR referencing it
   (`Revert "..."` title or `Reverts owner/repo#N` / `Reverts #N` body in the
   same repo) → cause `reverted`; if the timeline page cap was hit without a
   match (`truncated`), the candidate is counted as truncated and left
   unchanged rather than guessed.

`reverseAwardForClaim` locks the claim row, requires `status = 'merged'` and a
resolved PR with an existing `merged_pr` event, calls core `reverseAward` using
the original event's actual points (not frozen claim points), inserts the
negative `point_events` row with `reason = 'revert'` and `ON CONFLICT DO
NOTHING`, writes `audit_log` `claim.award_reversed` with the cause and original
event id, and leaves the claim `merged`. Re-listing a reversed claim is not
supported (a future `revert` event remains in the ledger and prevents a second
reversal). Per-candidate errors are recorded and continue; rate-limit signals
bubble up.

## Transaction boundaries and race analysis

| Operation | Locks / transaction | Races considered |
| --- | --- | --- |
| `startClaim` | One transaction: lock user row `FOR UPDATE`, share-lock issue+repo rows, check open/approved+listed, rating gate, active count, then read/update/insert claim `FOR UPDATE`. | Concurrent starts by one user serialize on the user lock, so the ≤ 5 active-claim cap cannot be exceeded; concurrent starts on the same `(user, issue)` see the first committed row and return `existing`/reactivate idempotently; one user and another user can both create active claims on the same issue; a worker sync changing issue rating/state waits on the share lock, so the claim freezes the exact issue values it validated. |
| `abandonClaim` | One transaction: lock user row `FOR UPDATE`, then claim row `FOR UPDATE`. | Concurrent abandon calls return `abandoned` then `already_abandoned`; concurrent abandon with verify-award serializes on the claim row — if verify wins the claim becomes `merged` and abandon returns `conflict`; if abandon wins verify sees `claim_not_active`. |
| `awardMergedClaim` | One transaction: lock claim `FOR UPDATE`, re-read user/issue/repo/maintainers, monthly usage query, insert ledger + update claim (or reject + audit). | Concurrent verifies of the same claim serialize on the claim row: first awards and flips to `merged`, later runs see `merged` and return `already_awarded`; the unique `(user_id, pr_node_id, reason)` index with `ON CONFLICT DO NOTHING` is the final idempotency backstop (including concurrent jobs/workers). Ban rechecked inside lock so a newly banned user is not awarded. Issue rating edits after claim only affect the issue row; award uses the frozen `points_at_claim`. Limitation: monthly repo usage is read inside the transaction but concurrent awards for **different** claims of the same user on different workers are not serialized by a shared user lock; the single `verify-claims` queue (`localConcurrency: 1`) and per-user sequential processing make this a soft-cap race under multi-instance deployments. |
| `rejectClaim` | One transaction: lock claim `FOR UPDATE`, update status/resolved PR, insert audit. | Concurrent rejects idempotently return `already_rejected`; a claim already merged/expired returns `claim_not_active`. |
| `expireStaleClaims` | One conditional `UPDATE ... WHERE status = 'active' AND claimed_at <= cutoff RETURNING id`. | Concurrent with verification: row locks serialize; whichever commits first decides (`merged` is no longer active so expiry skips it; `expired` makes verification see `claim_not_active`). Repeat run updates nothing. |
| `reverseAwardForClaim` | One transaction: lock claim `FOR UPDATE`, read original `merged_pr` event, check existing `revert`, insert negative row `ON CONFLICT DO NOTHING`, audit. | Concurrent reversal runs for the same claim serialize on the claim lock; a repeat sees the existing `revert` row and returns `already_reversed`; unique `(user_id, pr_node_id, reason)` blocks duplicates across workers. |
| `recordAbuseFlag` | One transaction: lock user `FOR UPDATE`, merge reason list, update user columns, insert audit. | Concurrent abuse flags serialize on the user lock and accumulate distinct reasons without losing the first flag timestamp; never bans. |
| `verify-claims` batch | User selection/read outside a transaction; per-user try/catch/finally marks `claims_checked_at`. | Oldest-checked-first ordering (`claims_checked_at ASC NULLS FIRST`, userId tiebreak) rotates users fairly; a failing user does not stop the batch and its timestamp still advances so the next tick retries other users; rate-limit signals bubble to the runner's deferral logic. |

## Account deletion and data export (shipped)

Account deletion removes personal data without destroying the append-only
points ledger or breaking foreign keys. `point_events`, `claims`,
`submissions` and `audit_log` reference `users.id` with `ON DELETE RESTRICT`,
and ledger rows are immutable, so **users are never hard-deleted**.

Owners can act at `/settings/account` (the deletion form action) or call the
APIs directly. Both paths require a fresh signed-in, non-banned session and are
rate-limited in Postgres by user and IP:

- `GET /api/account/export` returns a `no-store` JSON attachment
  (`osquest-export.json`, `formatVersion: 1`) with the user's profile fields,
  linked OAuth account metadata (no tokens), all-time totals, claims, point
  events, submissions, notifications and decoration ownership/equipment. It
  runs in a read-only repeatable-read transaction and never selects sessions or
  OAuth access/refresh tokens. Deleted accounts receive `410 account_deleted`.
- `POST /api/account/delete` (same-origin JSON `{ "confirm": "DELETE" }`) and
  the `/settings/account` server action call the same transactional deletion
  helper.

Deletion (`packages/db/src/queries/account.ts`, migration `0009` adds
`users.deleted_at`) locks the user row, returns `not_found`/`already_deleted`
idempotently, and in the same transaction:

1. Deletes the user's `accounts` OAuth links, `sessions` rows (immediate
   sign-out everywhere, including the current browser), equipped badges/frames,
   owned decorations and notifications (including admin messages received).
2. **Anonymizes the `users` row in place as a tombstone** while keeping its
   UUID so ledger/claim/submission/audit references stay valid:
   - `login` becomes `deleted-<uuid>` (unique; cannot collide with a GitHub login),
   - `github_id` becomes a deterministic synthetic negative bigint derived from
     the UUID (`deriveDeletedGitHubId`; GitHub IDs are positive, lowest 60 bits
     keep it within signed bigint range),
   - `name`, `email`, `email_verified`, `avatar_url`, `image`, `abuse_flag*` and
     `claims_checked_at` become `NULL`,
   - `role` becomes `user`, `banned_at` and `deleted_at` become the deletion
     timestamp (blocks future sign-in, claims, submissions and admin access),
   - `profile_public` becomes `false`; `created_at`
     and the UUID are kept.
3. Keeps `point_events`, `claims`, `submissions` and `audit_log` rows unchanged
   (audit entries keep the actor/target UUID as a pseudonymous reference) and
   appends one PII-free `user.deleted` audit entry (`meta: {}`). Repeated
   deletion writes no additional audit row.

After the transaction the API/action clears the browser session cookie
best-effort; the database session is already gone. The deletion response is
`no-store`. Tombstoned users are banned, so public queries exclude them from
leaderboards/profiles and no claim can be started for them; historical ledger
rows stay intact.

Open process note: backups/PITR taken before deletion retain the deleted PII
until the retention window expires, and restoring an older backup can
reintroduce a pre-tombstone row; see `docs/ops/BACKUPS.md`. The `/privacy` page
documents the retention window and deletion behavior. Feature tests live in
`packages/db/src/account.integration.test.ts`,
`apps/web/src/app/api/account/*/route.test.ts`,
`apps/web/src/app/settings/account/*.test.ts` and the `/privacy` page test.
