# GitHub API notes

Source of truth for the GitHub REST and GraphQL calls made by `packages/github`.
Field names and limits below were checked against `docs.github.com` on 2026-12-17.
Only the worker (and server-side admin/submission code) may import this package.

## Request basics

- Base URL: `https://api.github.com`; GraphQL endpoint: `https://api.github.com/graphql`.
- API version header: `X-GitHub-Api-Version: 2022-11-28` (pinned; review later when a
  newer version is published).
- Headers sent: `Accept: application/vnd.github+json`, `Authorization: Bearer <token>`,
  `User-Agent: osquest-worker`, and the API version header.
- Tokens come only from `GITHUB_TOKENS` via `@osquest/config`. Token values are never
  logged, persisted, or placed in errors. Any token-shaped substring in an error message
  is replaced with `[REDACTED]`. Error objects contain only `method`, `url`,
  `requestId`, `message` and kind-specific fields, never headers or response bodies.
- Redirects are requested with `redirect: "manual"` and followed only when the target is
  `https://api.github.com` (301/302/303/307/308, up to 5 hops). A redirect to any other
  host is rejected with `Forbidden` and the target is never fetched, so `Authorization`
  is never sent to another host.
- Serialize worker calls where possible: GitHub recommends avoiding concurrent requests
  and pausing at least 1 second between mutative requests.

## GitHub OAuth sign-in (Auth.js, web only)

- `/admin` signs in through Auth.js GitHub OAuth using `AUTH_GITHUB_ID` /
  `AUTH_GITHUB_SECRET` and `AUTH_SECRET` (database sessions). This uses the Auth.js
  provider in `apps/web`, not `@osquest/github` or `GITHUB_TOKENS`, and the web app still
  must not import the worker GitHub client.
- The provider is configured with `authorization.params.scope: "read:user"` only.
  `userinfo` is the string `https://api.github.com/user`, which replaces Auth.js's
  default profile handler (and its `/user/emails` fallback), so sign-in calls `GET /user`
  and does not request or fetch emails. Email is not used for account linking.
- The GitHub profile is validated with zod: numeric `id` (safe integer or decimal string
  normalized to a decimal string within PostgreSQL bigint range), `login` matching
  `^[A-Za-z0-9][A-Za-z0-9-]{0,99}$`, `avatar_url` as an `http(s)` URL up to 1000 chars,
  and `email` as a valid email or empty string mapped to `null`.
- Accounts are keyed by GitHub's numeric user ID (`provider_account_id` holds the
  decimal ID; `users.github_id` is the bigint identity). Sign-in refreshes login/avatar
  and refuses banned users (`bannedAt` is checked in the Auth.js `signIn` callback and
  adapter `createUser`).
- The adapter drops OAuth token fields before persistence: `linkAccount` allowlists only
  `provider`, `providerAccountId`, `userId`, `type: "oauth"` and `scope`. Access,
  refresh and ID tokens are never stored or logged; Auth.js logging is limited to safe
  warning codes / error names.

## REST endpoints

All responses are validated with zod and normalized into domain types. REST IDs are JSON
numbers; only safe integers are accepted, otherwise the response fails with
`SchemaMismatch`. They are converted to `bigint` (never kept as JS numbers).

| Helper | Request | Rate limit / cost | Failure modes and notes |
| --- | --- | --- | --- |
| `getRepo(owner, repo)` | `GET /repos/{owner}/{repo}` ([docs](https://docs.github.com/en/rest/repos/repos?apiVersion=2022-11-28#get-a-repository)) | Core bucket, 1 request. Conditional; authenticated `304` does not count against the primary limit. | `301`/`302`/`307`/`308` rename redirect followed within `api.github.com`; `renamedFrom` is set when response `full_name` differs from the requested name. `404`/`410` -> `NotFound` (deleted, renamed permanently without redirect, or not visible). `403`/`429` -> rate-limit handling or `Forbidden`. 5xx/network -> retries then `Transient`. Bad shape -> `SchemaMismatch`. `archived`, `fork`, empty (`size === 0`) and visibility are normalized. |
| `listContributors(owner, repo, { limit })` | `GET /repos/{owner}/{repo}/contributors?per_page=N` ([docs](https://docs.github.com/en/rest/repos/repos?apiVersion=2022-11-28#list-repository-contributors)) | Core bucket, 1 request per page (first page up to `limit`; max 100). Conditional. | `204` -> empty list (empty repository). `404` -> `NotFound`. Link header `rel=next` is followed only to `https://api.github.com`; non-GitHub links -> `Forbidden` without fetching. Input `limit` must be a positive integer. |
| `getFileContent(owner, repo, path, { ref, maxChars })` | `GET /repos/{owner}/{repo}/contents/{path}?ref=...` ([docs](https://docs.github.com/en/rest/repos/contents?apiVersion=2022-11-28#get-repository-content)) | Core bucket, 1 request. Conditional. | File response content is decoded from base64; `encoding: "none"` or missing content yields `content: null, truncated: true`. Directory responses return entries. `maxChars` truncates decoded text. `404` -> `NotFound`. Non-GitHub redirects rejected. |
| `getReadme(owner, repo, { ref, maxChars })` | `GET /repos/{owner}/{repo}/readme?ref=...` ([docs](https://docs.github.com/en/rest/repos/contents?apiVersion=2022-11-28#get-a-repository-readme)) | Core bucket, 1 request. Conditional. | Missing README -> `NotFound`. Decodes base64 and supports `maxChars`. |
| `listOpenIssues(owner, repo, { since, perPage })` | `GET /repos/{owner}/{repo}/issues?state=open&per_page=N&since=ISO` ([docs](https://docs.github.com/en/rest/issues/issues?apiVersion=2022-11-28#list-repository-issues)) | Core bucket, 1 request per page (default 100/page). | Follows `Link: rel="next"` until absent, validating that each next URL is `https://api.github.com`. Entries containing a `pull_request` object are excluded. `since` is passed as an ISO timestamp to limit results to recently updated items. No conditional requests or local cursor; pages are paginated via GitHub `Link` headers. `since` must be a valid Date, `perPage` 1-100. |
| `searchRepositories(query, { sort, order, perPage, page })` | `GET /search/repositories?q=...&sort=...&order=...&per_page=...&page=...` ([docs](https://docs.github.com/en/rest/search/search?apiVersion=2022-11-28#search-repositories)) | Search bucket, stricter limit: authenticated 30 requests/minute per token. `SearchLimiter` enforces a per-token 60s sliding window of 30; when full, waits until a slot opens by default (or returns `RateLimited` with `resource: "search"` if waiting is disabled or cycles are exhausted). | Query is trimmed and must be 1-256 chars with at most 5 `AND`/`OR`/`NOT` boolean operators (our boundary guard); `perPage` 1-100; `page >= 1`. `incomplete_results` is exposed. `403`/`429` uses the same rate-limit/secondary handling. |
| `getPullRequestState(owner, repo, pullNumber)` | `GET /repos/{owner}/{repo}/pulls/{pull_number}` ([docs](https://docs.github.com/en/rest/pulls/pulls?apiVersion=2022-11-28#get-a-pull-request)) | Core bucket, 1 request, not conditional. | `pullNumber` must be a positive integer (local input error before any request). Normalized to `{ number, nodeId, url, state: "open" \| "closed", merged, mergedAt }`. `404`/`410` → `NotFound`; `403`/`429` rate-limit handling; bad shape → `SchemaMismatch`. Used by `detect-reversals` to detect force-closed/unmerged awards. |
| `getIssueState(owner, repo, issueNumber)` | `GET /repos/{owner}/{repo}/issues/{issue_number}` ([docs](https://docs.github.com/en/rest/issues/issues?apiVersion=2022-11-28#get-an-issue)) | Core bucket, 1 request, not conditional. | `issueNumber` must be a positive integer. Normalized to `{ number, state: "open" \| "closed", stateReason: string \| null }`. `404`/`410` → `NotFound`; bad shape → `SchemaMismatch`. Used by `detect-reversals` to detect a reopened closing issue. |
| `detectRevertPullRequest(owner, repo, pullNumber, { maxPages, perPage })` | `GET /repos/{owner}/{repo}/issues/{pull_number}/timeline?per_page=...` ([docs](https://docs.github.com/en/rest/issues/timeline?apiVersion=2022-11-28#list-timeline-events-for-an-issue)) | Core bucket, 1 request per timeline page; default 5 pages × 100 events, `maxPages` 1–20, `perPage` 1–100. | Scans `cross-referenced` events for a merged (`source.issue.pull_request.merged_at != null`) same-repository pull request that is not the PR itself and matches `isRevertPullRequest` (title starts `Revert "` case-insensitively, or body contains `Reverts <owner>/<repo>#<n>` / `Reverts #<n>`). Follows `Link: rel="next"` only to `https://api.github.com`; a non-GitHub link → `Forbidden` without fetching. Returns `{ reverted, revertPrNumber, revertPrUrl, truncated }`; hitting `maxPages` sets `truncated: true` with `reverted: false`. Bad shape → `SchemaMismatch`. Fixtures: `timeline-reverted.json`, `timeline-clean.json`. |

Pagination docs used for `Link` behavior:
<https://docs.github.com/en/rest/using-the-rest-api/using-pagination-in-the-rest-api>.

## GraphQL queries

Queries are constants in `packages/github/src/queries.ts`. Every query requests:

```graphql
rateLimit {
  limit
  remaining
  used
  resetAt
  cost
}
```

The response `rateLimit` fields are applied to the token's `graphql` bucket; the `cost`
value is the source of truth for actual query cost. GraphQL BigInt values such as
`fullDatabaseId` are serialized as strings by GitHub and parsed to `bigint`; global node
IDs (`id`) remain strings. See
[global node IDs](https://docs.github.com/en/graphql/guides/using-global-node-ids) and the
[GraphQL objects reference](https://docs.github.com/en/graphql/reference/objects)
(`Repository`, `PullRequest`, `Issue`, `User`, `License`).

| Helper | Query shape | Cost | Failure modes and notes |
| --- | --- | --- | --- |
| `repoOverview(owner, name)` | `repository(owner, name)`: `id`, `fullDatabaseId`, `name`, `nameWithOwner`, `owner.login`, `description`, `isArchived`, `isEmpty`, `isFork`, `visibility`, `stargazerCount`, `forkCount`, `pushedAt`, `createdAt`, `updatedAt`, `defaultBranchRef.name`, `primaryLanguage.name`, `licenseInfo { key name spdxId }`, `repositoryTopics(first: 20)`, `issues(states: [OPEN]) { totalCount }`, `languages(first: 10, orderBy: { field: SIZE, direction: DESC }) { totalCount totalSize edges { size node { name } } }`. | Actual `rateLimit.cost`; minimum 1 point. See [GraphQL rate limits](https://docs.github.com/en/graphql/overview/rate-limits-and-query-limits-for-the-graphql-api). | `repository: null` -> `NotFound`; GraphQL `NOT_FOUND`/`FORBIDDEN`/`RATE_LIMITED` map to typed errors; schema/field errors -> `SchemaMismatch`; unknown errors -> retryable `Transient`. Topics are capped at the first 20; languages at the top 10. REST has no `isEmpty` flag, so GraphQL is preferred for repo facts. |
| `issuesPage(owner, name, cursor, { pageSize })` | `repository.issues(first: $first, after: $after, states: [OPEN], orderBy: { field: UPDATED_AT, direction: DESC })`: `id`, `fullDatabaseId`, `number`, `title`, `body`, `state`, `createdAt`, `updatedAt`, `author.login`, `labels(first: 50) { nodes { name } }`, `comments { totalCount }`, `pageInfo { hasNextPage endCursor }`. | Actual `rateLimit.cost`; minimum 1 point. | Default page size 50 (1-100). `body` is truncated by us to 2,000 characters (`BODY_EXCERPT_MAX_CHARS`). `repository: null` -> `NotFound`. Labels are capped at 50 per issue. Cursor is opaque `endCursor`. |
| `userMergedPullRequests(login, { mergedSince, cursor, maxPages, pageSize })` | `user(login).pullRequests(first: $first, after: $after, states: [MERGED], orderBy: { field: UPDATED_AT, direction: DESC })`: `id`, `number`, `title`, `url`, `mergedAt`, `mergedBy.login`, `additions`, `deletions`, `changedFiles`, `updatedAt`, `author.login`, `repository { id fullDatabaseId databaseId nameWithOwner name owner.login }`, `closingIssuesReferences(first: 5) { nodes { number repository { nameWithOwner } } }`, `files(first: 100) { nodes { path } pageInfo { hasNextPage } }`, `pageInfo { hasNextPage endCursor }`. | Actual `rateLimit.cost`; minimum 1 point. Nested connections (`closingIssuesReferences`, `files`) are evaluated per PR, so cost grows with page size. | Queried per user, not per issue. Default page size 50, default `maxPages` 10. See "Merged PR pagination and test detection" below. Missing user -> `NotFound` (GraphQL `NOT_FOUND` or `user: null`). `closingIssuesReferences` is capped at 5 per PR. |
| `batchRepoStats(ids, { maxEstimatedCost })` | Aliased `node(id: $idN) { ... on Repository { <repository base fields> } }` for each id, plus `rateLimit`. Hard cap 50 aliases per request (`MAX_BATCH_ALIASES_PER_REQUEST`). | GitHub documents no exact point formula for root `node(id:)` aliases; initial estimate is 1 point/alias, max estimated cost defaults to 100. After every response, the next chunk size is recalculated from actual `rateLimit.cost / aliasCount` (minimum 0.01). | Top-level query errors that are not tied to an alias fail the call with the mapped typed error. Per-alias errors (error `path[0]` is `rN`) and `null` aliases become item errors (`BatchRepoStatsItem.error`) while other items succeed. A missing/null node maps to `NotFound` per item. |

GraphQL field references used while writing these queries:

- `Repository` (including `fullDatabaseId`, `isEmpty`, `languages`,
  `repositoryTopics`, `issues`, `pullRequests`): <https://docs.github.com/en/graphql/reference/objects#repository>
- `PullRequest` (including `closingIssuesReferences`, `files`, `mergedBy`):
  <https://docs.github.com/en/graphql/reference/objects#pullrequest>
- `Issue` (`labels`, `comments`, `closedByPullRequestsReferences` fallback):
  <https://docs.github.com/en/graphql/reference/objects#issue>
- `User` (`pullRequests`): <https://docs.github.com/en/graphql/reference/objects#user>
- `License` (`key`, `name`, `spdxId`):
  <https://docs.github.com/en/graphql/reference/objects#license>
- `RateLimit` (`limit`, `remaining`, `used`, `resetAt`, `cost`):
  <https://docs.github.com/en/graphql/reference/objects#ratelimit>

## Merged PR pagination and test detection

GitHub returns `user.pullRequests` ordered by `UPDATED_AT DESC`, not by `mergedAt`.
A PR merged before the cutoff can still appear first because it was recently updated
(commented on, labeled, etc.). Therefore:

1. `mergedSince` is required and filters returned PRs by `mergedAt >= mergedSince`.
2. Pagination stops early only when `pageInfo.hasNextPage` is false, or when a **full**
   page has every `updatedAt < mergedSince`. Because `mergedAt <= updatedAt`, such a
   page and every later page are guaranteed to be older than the cutoff.
3. If the `maxPages` limit (default 10) is reached first, the result is
   `{ truncated: true, nextCursor }` with `nextCursor = pageInfo.endCursor` and the
   caller can resume from that cursor. `truncated: false` means either all pages were
   exhausted or the cutoff stop condition was safely reached.

`testsTouched` is tri-state:

- `"yes"`: at least one fetched file path matches our test-path patterns
  (`tests/`, `test/`, `__tests__/`, `spec/`, `specs/`, `test_*`, `*.test.*`, `*.spec.*`,
  `*_test.*`, `*_spec.*`, `test.*`, `spec.*`).
- `"no"`: the complete file list was fetched (`files.pageInfo.hasNextPage` is false) and
  none matched.
- `"unknown"`: the file list was truncated (`files.pageInfo.hasNextPage` is true) and no
  fetched path matched, or content could not be classified confidently.

**Consumers MUST treat `"unknown"` as false (no test bonus).** Only `"yes"` earns a
bonus. With `files(first: 100)`, a PR with more than 100 changed files will often be
`"unknown"` unless a test file appears in the first 100 paths.

## Error model

Every helper returns `Result<T, GitHubError>`; errors have `kind`, `retryable`, `method`,
`url`, `requestId`, and a `message` with tokens redacted.

| Kind | Retryable | Mapping |
| --- | --- | --- |
| `not_found` | no | REST 404/410; GraphQL `NOT_FOUND`; GraphQL `repository`/`user` is `null`; batch alias missing. |
| `forbidden` | no | REST 401/403/422 and other non-retryable 4xx; redirect to a non-GitHub host; GraphQL `FORBIDDEN`; local input validation errors (status 422). |
| `rate_limited` | yes | REST 403/429 with `x-ratelimit-remaining: 0` and reset time; all tokens exhausted (includes earliest reset, `resource`); GraphQL `RATE_LIMITED` (resource `graphql`, reset from `rateLimit.resetAt` when present); search limiter exhausted when waiting is disabled. |
| `secondary_rate_limited` | yes | REST 403/429 with `retry-after`, status 429, or secondary/abuse message that is not a primary exhaustion; GraphQL `RATE_LIMITED` message mentioning secondary. Carries `retryAt` and `retryAfterSeconds`. |
| `transient` | yes | 5xx and network/timeout errors after retries; unrecognized GraphQL errors; too many redirects. |
| `schema_mismatch` | no | Any response failing zod validation, unsafe REST numeric ID, or GraphQL message indicating an unknown/missing field or wrong type. |

## Rate limits, retries and tokens

- REST primary limits (authenticated): core 5,000 requests/hour per token; search
  30 requests/minute per token. GraphQL primary: 5,000 points/hour per user. Primary
  limits for REST and GraphQL are separate. References:
  [REST rate limits](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api),
  [REST best practices](https://docs.github.com/en/rest/using-the-rest-api/best-practices-for-using-the-rest-api),
  [GraphQL rate limits and node limits](https://docs.github.com/en/graphql/overview/rate-limits-and-query-limits-for-the-graphql-api).
- Secondary limits include concurrency (100 concurrent shared across REST/GraphQL),
  points/minute (900 REST points/minute per endpoint, 2,000 GraphQL points/minute), and
  other abuse limits. The client never intentionally probes after a 403/429.
- Token pool: round-robin per resource bucket (`core`, `search`, `graphql`), tracking
  `limit`, `remaining`, and `resetAt` per token. A token with `remaining: 0` before its
  reset is skipped. When every token is exhausted, the default policy fails immediately
  with `RateLimited` carrying the earliest reset time; `quotaPolicy: "wait"` sleeps up
  to 3 wait cycles. Primary 403/429 with `remaining: 0` and a reset time marks that token
  exhausted and rotates to another token.
- Secondary rate limits: honor `retry-after` (delta seconds or HTTP date); wait at least
  60 seconds when no `retry-after` and no reset time is present; exponential backoff up
  to 3 secondary attempts (default); then return `SecondaryRateLimited`. Waits are capped
  at 15 minutes.
- Transient errors: up to 3 attempts (default) with exponential backoff starting at 250ms
  and 0.5-1.0 jitter. Request timeout defaults to 15s. Max redirects default to 5.
- GitHub recommends staying well below the secondary limits and using webhooks instead
  of polling where possible; the client does not implement a concurrency queue, so the
  worker should not fire unbounded parallel calls.

## Conditional requests and ETagStore

- An `ETagStore` stores **validators only** (`etag`, `lastModified`, `bodyHash`,
  `fetchedAt`), keyed by `GET <full URL including query>`. Bodies are deliberately not
  stored. A 304 response carries no body, so callers receive `{ notModified: true }`.
- **Important:** ETag validators must only be sent when the worker still holds the
  corresponding row, because a `304` returns no body. If the worker's `http_cache` row
  and the cached content/row are gone, it must skip the conditional request (send no
  `If-None-Match`/`If-Modified-Since`) or delete the validator first; otherwise a 304
  would leave the caller with no data to use. The validator store cannot detect this on
  its own.
- Conditional requests are used for `getRepo`, `listContributors` (first page),
  `getFileContent`, and `getReadme`. `listOpenIssues`, `searchRepositories`,
  `getPullRequestState`, `getIssueState` and `detectRevertPullRequest` are not
  conditional because result sets change frequently or pagination/search cursors do
  not map cleanly to a single cached row.
- Validator get/set failures are best-effort and never fail the GitHub request. A `304`
  refreshes the validator's `fetchedAt` and any new validator headers while keeping the
  existing values when absent.

## Assumptions and limitations

- API version `2022-11-28` is pinned; review for newer versions later and refresh
  fixtures when changing it.
- GraphQL `fullDatabaseId` is parsed from its JSON string representation to `bigint`.
  REST IDs must be safe JS integers or the request fails with `SchemaMismatch`; if
  GitHub ever returns an unsafe REST ID we fail loudly rather than lose precision.
- REST has no `is_empty` flag; `RepoFacts.isEmpty` from REST is derived from `size === 0`.
  GraphQL uses `isEmpty`. Empty or null description/language/license/pushedAt are kept
  as `null`. GraphQL `defaultBranchRef` is nullable (empty repo) and falls back to
  `"main"` for `RepoFacts.defaultBranch`.
- Query caps: `repositoryTopics(first: 20)`, `labels(first: 50)`,
  `closingIssuesReferences(first: 5)`, `languages(first: 10)`, `files(first: 100)`.
  Only issues and user PRs are cursor-paginated in v1; larger topic/label/closing-issue
  lists are not fetched further.
- `testsTouched` limitation: only the first 100 changed files per PR are inspected. When
  the list is truncated and no test path was seen, the value is `"unknown"`; consumers
  must treat it as false (no bonus). Fetching the remaining files is not implemented in
  v1.
- Documented fallbacks (not implemented in v1, record here for later):
  - Revert detection (`detectRevertPullRequest`): GitHub exposes no "is reverted" PR
    flag. A merged revert is detected from the original PR's timeline
    (`/issues/{n}/timeline`, since every PR is an issue): a `cross-referenced` event
    from a merged same-repo PR whose title starts `Revert "` (case-insensitive) or whose
    body contains `Reverts <owner>/<repo>#<n>` (or shorthand `Reverts #<n>`). The scan
    follows GitHub `Link` pagination up to 5 pages × 100 events by default (max 20);
    when capped it returns `truncated: true` and the worker leaves the claim unchanged
    (reported in `stats.truncated`) rather than guessing. A reverted PR with no
    cross-reference timeline event or a non-matching revert message is not detected.
  - For closing issues, GitHub's GraphQL `Issue.closedByPullRequestsReferences(includeClosedPrs: true)`
    can be queried from the issue side if `PullRequest.closingIssuesReferences` is
    insufficient or capped.
  - For PR files beyond the first 100, REST
    `GET /repos/{owner}/{repo}/pulls/{pull_number}/files` can list all changed files
    (paginated) and classify `testsTouched` without the GraphQL `first: 100` cap.
- `batchRepoStats` assumes at least about 1 primary point per alias and recalibrates
  from `rateLimit.cost`; if GitHub's undocumented alias cost formula changes, the first
  chunk may over- or under-estimate cost, but the next chunk adapts. The hard cap of 50
  aliases per request is never exceeded.
- The live test (`pnpm test:live`) reads tokens via `loadGitHubTokens()` from
  `@osquest/config`; if `GITHUB_TOKENS` is unset/blank it skips through Vitest's skip
  mechanism and prints `live: skipped (no GITHUB_TOKENS)`. It makes 3 real calls (REST
  repo, README, GraphQL overview) against `octocat/Hello-World`, prints one summary line
  (`live: N calls ok, core quota remaining X, graphql cost Y`), and never prints a token
  or Authorization header.
