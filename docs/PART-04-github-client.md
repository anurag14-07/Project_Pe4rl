# PART 04: GitHub client

Goal: a resilient, typed, rate-limit-aware GitHub client. This is the most failure-prone part of the system, so it deserves its own package.
Depends on: 01. Can run in parallel with 02 and 03. Blocks: 05, 07.

## A. AGENTS.md block (save as `packages/github/AGENTS.md`)

- Only apps/worker and server-side admin/submission code may import this package. Never import it in public page code.
- Every response is parsed with a zod schema. If GitHub changes a shape, we fail loudly in one place.
- Respect rate limits proactively: read x-ratelimit-remaining and x-ratelimit-reset, and GraphQL rateLimit { cost remaining resetAt }.
- Honor retry-after and secondary-rate-limit responses. Never hammer after a 403/429.
- Use conditional requests (If-None-Match with ETag). A 304 is a success that costs nothing against the primary limit for authenticated requests.
- Tests use recorded fixtures (JSON files). No live network calls in unit tests.
- Tokens come from the pool in config. Never log a token, and redact Authorization headers in error objects.

## B. Agent prompt

````
ROLE
You are a senior backend engineer experienced with the GitHub REST and GraphQL APIs. Read /AGENTS.md and packages/github/AGENTS.md.
Check the official GitHub docs for exact endpoints, fields and limits. Do not guess field names. Record doc links in docs/GITHUB_API_NOTES.md.

TASK
Build packages/github: a typed client used by the worker.

CAPABILITIES
1. Token pool: round-robin across GITHUB_TOKENS, tracking remaining quota and reset time per token. Skip exhausted tokens, and sleep or fail
   with a typed RateLimited error carrying the reset time when all are exhausted.
2. HTTP layer: wraps fetch with timeouts, retries with exponential backoff and jitter for 5xx and network errors, respect for retry-after,
   and conditional requests backed by an ETagStore interface (the worker later implements it with the http_cache table; provide an in-memory version for tests).
3. REST helpers: getRepo, listContributors (top N), getFileContent (for CODEOWNERS, MAINTAINERS, CONTRIBUTING.md, README excerpt), listOpenIssues
   (paginated, excludes pull requests, since-aware), searchRepositories (pace requests: the search API has a stricter per-minute limit, so add a dedicated limiter).
4. GraphQL helpers (typed queries stored as constants):
   - repoOverview(owner, name): repo facts, languages, license, open issue count, topics in one query.
   - issuesPage(owner, name, cursor): labels, comments totalCount, createdAt, updatedAt, body (truncated by us), state.
   - userMergedPullRequests(login, cursor): merged PRs with number, mergedAt, mergedBy, additions, deletions, changedFiles,
     repository { nameWithOwner databaseId owner login }, closingIssuesReferences(first: 5) { nodes { number repository { nameWithOwner } } }, and a way to know if tests were touched
     (fetch file paths for the first N files if the API allows; otherwise document the limitation and a fallback).
   - batchRepoStats(ids[]): aliased query fetching many repos per request to save quota, with a cost guard that splits batches when the estimated cost is high.
5. Normalizers: map GitHub shapes into internal domain types (RepoFacts, IssueFacts, MergedPrFacts) so the rest of the codebase never sees raw GitHub JSON.
6. Error model: typed errors (NotFound, Forbidden, RateLimited, SecondaryRateLimited, Transient, SchemaMismatch) with a `retryable` flag.

TESTING
- Fixture-driven tests for every helper and normalizer, including: 304 handling, repo renamed (301), repo deleted (404), empty repo,
  archived repo, issue list containing PRs, pagination across 3 pages, rate-limit exhaustion and token rotation, secondary rate limit backoff.
- A contract test that validates fixtures against the zod schemas.
- An opt-in `pnpm test:live` script (skipped without a token) that runs 2-3 real calls against a small public repo to detect API drift.

ACCEPTANCE CRITERIA
- Zero `any` in the public API. Every function returns typed domain objects or typed errors.
- With 3 fake tokens in tests, load spreads across them and exhausted ones are skipped.
- A repeated getRepo call with a stored ETag sends If-None-Match and returns {notModified: true} on 304.
- docs/GITHUB_API_NOTES.md lists each endpoint/query used, its rate-limit cost, and its failure modes.

PROCESS
Plan first with the list of endpoints and doc links. Implement HTTP layer and token pool before any helper.
````
