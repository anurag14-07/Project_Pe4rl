# Claim auth and mutation rules (Part 07)

- Authentication: Auth.js with the GitHub provider, scope `read:user` only. Do not persist OAuth access tokens in the database.
- A claim is created only for an authenticated, non-banned user, for an issue that is currently open, with difficulty and points copied from the issue row inside one transaction.
- A user can hold at most 5 active claims. Claims go stale (expired) after 30 days without a linked PR. Both numbers are constants.
- The redirect to github.com happens only after the claim row is committed.
- PR verification is polling (we cannot receive webhooks for repos we do not own). The worker verifies using its own GitHub tokens against the user's PUBLIC merged PRs.
- A PR qualifies only if ALL hold: merged; author login equals the claimant's login; it appears in `closingIssuesReferences` of the claimed issue (or an explicit, documented fallback rule); merged after the claim time; repository matches the claimed issue's repository.
- Points come only from `packages/core` `awardForMergedPr`. The worker writes ledger rows and updates claim status in one transaction.
- Never award twice: rely on the unique constraint `(user_id, pr_node_id, reason)` and treat a conflict as success.
- Any rule block is recorded in `point_events.meta` or `claims.status` with a reason code, never silently skipped.

## How `apps/web` implements this block

- `apps/web/src/lib/claim-auth.ts` resolves the session's internal user UUID against Postgres on every request (`getAuthUserById`) and refuses missing or `banned_at` users; a session claim is never trusted for identity or ban state.
- `apps/web/src/lib/http-boundary.ts` enforces same-origin JSON POSTs on `/api/claims` and `/api/claims/abandon`: canonical `Origin` matching `Host`, request origin or `SITE_URL`; `Sec-Fetch-Site` must be absent or `same-origin`; `Content-Type: application/json`; bounded body (4096 bytes for claim bodies). CSRF is covered by these origin checks plus `SameSite=Lax` Auth.js cookies.
- Zod validates every boundary input (issue id UUID, strict JSON body, page query params). User ids never come from the request body; the server derives them from the fresh session lookup. `GET /api/claims/start?issue=<uuid>` only redirects to the stored GitHub issue URL after `startClaim` committed, and re-checks the URL with `isAllowedGitHubIssueUrl`.
- `/login` keeps intent in a same-origin-only `callbackUrl` (`apps/web/src/lib/callback-url.ts`); unsafe external, protocol-relative, backslash, encoded-slash and non-http(s) targets fall back to `/dashboard`. Auth.js `redirect` applies the same origin policy via `resolveAuthRedirect`. The claims tracker lives at `/dashboard`; legacy `/claims` links permanently redirect there preserving validated `status`, `cursor` and `claim_error` params.
- Rate limits live in `apps/web/src/lib/rate-limit.ts` (fixed window per IP and per user, process-local; see `docs/DECISIONS.md` and `docs/CLAIM_FLOW.md`). The Postgres constraints (`claims_user_id_issue_id_key`, `users.banned_at`, transaction locks) remain the authoritative guard.
- The HTTP layer never imports `@osquest/github` or worker modules; it calls `@osquest/db` helpers (`startClaim`, `abandonClaim`, `listUserClaims`) only.
