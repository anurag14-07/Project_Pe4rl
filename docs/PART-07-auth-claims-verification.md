# PART 07: Auth, claims, PR verification and points awarding (the core loop)

Goal: the product's heart. A user clicks an issue, signs in with GitHub, the claim is recorded, and when their merged PR closes that issue they get exactly the frozen points, exactly once.
Depends on: 02, 03, 04, 05, 06. Blocks: 08, 09.

## A. AGENTS.md block (save as `apps/web/src/server/claims/AGENTS.md` and mirror the verification rules in `apps/worker/src/jobs/AGENTS.md`)

- Authentication: Auth.js with the GitHub provider, scope read:user only. Do not persist OAuth access tokens in the database.
- A claim is created only for an authenticated, non-banned user, for an issue that is currently open, with difficulty and points copied from the issue row inside one transaction.
- A user can hold at most 5 active claims. Claims go stale (expired) after 30 days without a linked PR. Both numbers are constants.
- The redirect to github.com happens only after the claim row is committed.
- PR verification is polling (we cannot receive webhooks for repos we do not own). The worker verifies using its own GitHub tokens against the user's PUBLIC merged PRs.
- A PR qualifies only if ALL hold: merged; author login equals the claimant's login; it appears in closingIssuesReferences of the claimed issue (or an explicit, documented fallback rule); merged after the claim time; repository matches the claimed issue's repository.
- Points come only from packages/core awardForMergedPr. The worker writes ledger rows and updates claim status in one transaction.
- Never award twice: rely on the unique constraint (user_id, pr_node_id, reason) and treat a conflict as success.
- Any rule block is recorded in point_events.meta or claims.status with a reason code, never silently skipped.

## B. Agent prompt

````
ROLE
You are a senior engineer who builds secure auth flows and money-like ledgers. Read /AGENTS.md, apps/web/AGENTS.md, apps/worker/AGENTS.md, packages/core/AGENTS.md.

TASK
Implement login, the claim flow, PR verification and awarding.

WEB SIDE
1. Auth.js (v5) with Drizzle adapter, GitHub provider, JWT or database sessions (choose one, justify in DECISIONS.md), scope read:user.
   On first login upsert the users row by github_id (login may change, id never does). Reject banned users.
2. Login interstitial: when a visitor clicks "Work on this" while signed out, send them through GitHub OAuth and return to the same issue, preserving the intent
   (callbackUrl validated against our own origin to prevent open redirects).
3. POST /api/claims (server action or route handler): zod-validated; checks login, ban status, issue open, max 5 active claims, no duplicate claim;
   in ONE transaction inserts the claim with difficulty_at_claim and points_at_claim copied from the issue; returns the GitHub issue URL.
   The UI then navigates to that URL in a new tab. Idempotent: repeating the call returns the existing claim.
4. "My claims" page: active, merged, expired, rejected, each with the frozen points and a link to the PR if found. Abandon button (sets status abandoned).
5. Rate limits on claim endpoints (per user and per IP).

WORKER SIDE
6. verify-claims job (every 10 minutes, plus a fast lane every 2 minutes for users with a claim created in the last 24h):
   - select users with active claims (batch, oldest-checked first);
   - for each, call userMergedPullRequests via packages/github, using conditional requests where possible;
   - match PRs to claims by the qualification rules above;
   - call awardForMergedPr with data from the PR and repo; inside one transaction insert the point_events row, set claim.status = merged and resolved_pr_node_id;
   - if blocked by an anti-abuse rule, set claim.status = rejected with a reason code (and keep the row for audit);
   - per-user failures never abort the batch.
7. detect-reversals job (daily): for merged claims from the last 60 days, re-check the PR; if reverted or the closing issue was reopened, write a negative ledger row once (use reason "revert").
8. expire-claims job (hourly): move stale active claims to expired.
9. Abuse hooks: after each award, run detectReciprocalPairs and isBurstFarming from packages/core; on a hit, write an audit_log entry and flag the user for admin review (do not auto-ban).

SECURITY
- CSRF protection on all mutating routes (same-origin checks or tokens). Cookies httpOnly, secure, sameSite=lax.
- Authorization checked server-side on every route. Never trust a user id from the request body.
- No access tokens stored. Logs contain github ids, not tokens.
- Account deletion endpoint design is documented (anonymize user, keep ledger rows referencing a tombstone user) even if the UI ships later.

TESTING
- Unit tests: qualification matching (wrong author, wrong repo, merged before claim, PR closes a different issue, PR closing multiple issues).
- Integration tests: full flow with a fake GitHub client: claim -> verify -> points exactly once even when verify runs 3 times concurrently (use a DB transaction race test);
  frozen points stay unchanged after the issue difficulty is edited; revert writes a single negative row.
- E2E (Playwright with a mocked OAuth provider): signed-out click -> login -> claim recorded -> redirect URL correct.

ACCEPTANCE CRITERIA
- Running verification many times never creates duplicate point_events.
- Changing an issue's difficulty after claim does not change the awarded points.
- Open-redirect attempts through callbackUrl are rejected (test included).
- Totals shown to the user equal SUM(points) from the ledger.
- docs/CLAIM_FLOW.md has a sequence diagram (Mermaid) and a table of every claim status transition.

PROCESS
Plan first (transaction boundaries and race analysis in writing). Then implement the web claim path, then the worker verification, then reversals and abuse hooks.
````
