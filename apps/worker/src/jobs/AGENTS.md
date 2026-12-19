# Claim verification, award, reversal and expiry rules (Part 07)

Mirror of the claim rules owned by `apps/worker`:

- Authentication happens only in `apps/web` (Auth.js GitHub provider, scope `read:user` only). The worker never talks to OAuth and never persists or logs tokens.
- A claim is created only for an authenticated, non-banned user, for an issue that is currently open, with rating and points copied from the issue row inside one transaction (`startClaim`). The worker never creates claims.
- A user can hold at most 5 active claims (`MAX_ACTIVE_CLAIMS_PER_USER`). Claims expire after 30 days without a linked PR (`CLAIM_EXPIRY_DAYS` via `expire-claims`). Both numbers are constants in `packages/core/src/constants.ts`.
- The redirect to github.com happens only after the claim row is committed; the worker is not involved in redirects.
- PR verification is polling (we cannot receive webhooks for repos we do not own). The worker verifies using its own GitHub tokens against the user's PUBLIC merged PRs (`userMergedPullRequests` GraphQL).
- A PR qualifies only if ALL hold: merged; author login equals the claimant's login; it appears in `closingIssuesReferences` of the claimed issue (a null closing-reference repository falls back to the PR's repository, which must equal the claimed repository); merged at or after the claim time; repository matches the claimed issue's repository. See `matchMergedPrToClaim` and `selectQualifyingMergedPr` in `@osquest/core`.
- When several PRs qualify, the earliest by `mergedAt` wins (ties broken by node id). A merged PR with no `mergedBy` login is rejected with `merged_by_unknown`.
- Points come only from `packages/core` `awardForMergedPr` using the frozen `claims.points_at_claim`. `awardMergedClaim` writes the `point_events` row and updates claim status/resolved PR in one transaction.
- Never award twice: rely on the unique constraint `(user_id, pr_node_id, reason)` and treat a conflict as success (`already_awarded`). Concurrent `verify-claims` runs serialize on the claim row lock.
- Any rule block is recorded in `point_events.meta` or `claims.status` with a reason code (`claims.status_reason`), never silently skipped. Core block codes reject the claim and write `audit_log` (`claim.rejected`).
- Anti-abuse hooks (`detectReciprocalPairs`, `isBurstFarming` from `@osquest/core`) run after an award; a hit writes `audit_log` (`user.abuse_flagged`) and flags `users.abuse_flagged_at`/`abuse_flag_reason` for admin review. Never auto-ban.
- `detect-reversals` re-checks merged claims for 60 days (`REVERSAL_RECHECK_DAYS`): reopened closing issue, force-closed/non-merged PR, or merged revert PR referencing the award. It writes one negative `point_events` row (`reason: "revert"`) through `reverseAward`; the original row is never updated or deleted and the claim stays `merged`.
- Jobs are idempotent and cancellable, catch per-user/per-item errors, record them in `job_runs.stats.errors`, and bubble `RateLimitedSignal` so the runner can defer the job.
