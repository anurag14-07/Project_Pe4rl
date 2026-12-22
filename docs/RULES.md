# MUGEN rules

This document explains every rule in `@osquest/core` in plain English. The
package is pure TypeScript: no I/O, no clocks, no randomness, no environment
variables and no imports from other workspace packages. Time and timestamps are
always passed in by the caller, and every public function validates its input
with zod and returns `reasons` so admins and contributors can see why a decision
was made. All tunable numbers and policy data live in
[`packages/core/src/constants.ts`](../packages/core/src/constants.ts).

## 1. Issue ratings (`classifyIssue`, `finalRating`, AI rater, `rate-ai`)

Every issue has a numeric **rating** from **500 to 2500 in steps of 10**. There is
no difficulty tier: the rating itself is the primary value, EXP is
`rating / 10`, and the web app filters issues by rating bands. The legacy
`issue_difficulty` enum remains only for historical `claims.difficulty_at_claim`;
new claims leave `difficulty_at_claim` `NULL`.

Rating sources and precedence are **manual > AI > label > heuristic**.
`calibrated` is reserved for a future outcome-based step and is never emitted by
`classifyIssue`; existing calibrated rows are pinned and never overwritten by AI
or heuristic jobs.

`classifyIssue` returns `{ rating, score, source, reasons }`, where `score` is
always the weak heuristic score and `source` is `"manual"`, `"label"` or
`"heuristic"`. Its precedence is:

1. **Manual override always wins.** If an admin set `manualOverride`, that
   numeric rating is used and `source` is `"manual"` (any valid 500–2500 step-10
   value).
2. **Strong labels come next.** Labels are trimmed, lowercased and internal
   whitespace is collapsed before exact matching (so `  Good   First Issue  `
   matches `good first issue`).
   - Easy labels: `beginner`, `good first issue`, `easy`, `starter` → rating
     **600**.
   - Hard labels: `hard`, `complex`, `architecture`, `security`, `performance`
     → rating **2000**.
   - If both an easy and a hard label are present, **hard wins**.
   - Label decisions use `source: "label"`.
   - Docs labels (`docs`, `documentation`) are **not** strong labels: they only
     feed the heuristic path.
3. **Otherwise the weak heuristic score decides** (`source: "heuristic"`).
   The score is additive and each signal adds its documented weight:
   - **Trivial title keyword (`-1`):** title matches, case-insensitively and on
     a word boundary, any keyword in `DIFFICULTY_TRIVIAL_TITLE_KEYWORDS`
     (`typo`, `spelling`, `readme`, `docs`, `documentation`, `comment`,
     `rename`, `bump`, `link`, `grammar`) plus its plain plural or `-ed` form
     only. So `typos`, `readmes`, `renamed` and `linked` match, while
     `Linking error in build`, `Commentary` and `hyperlink` do not.
   - **Docs label (`-1`):** any `docs` or `documentation` label adds the same
     trivial signal. These labels never set `source: "label"`.
   - **Trivial suppresses short-body:** when the trivial signal fires (title
     keyword or docs label), the very-short-body `+1` below is **not** added.
     The trivial `-1` itself remains additive and can be offset by other
     signals (`-1` is a normal score, not a forced floor).
   - `commentsCount >= 10` (`+1`)
   - `ageDays >= 180` (`+1`)
   - `bodyLength < 100` (a vague or empty body, `+1`; suppressed by trivial)
   - `mentionedFilesCount >= 3` (`+1`; when provided, null or omitted is
     ignored so rows created before `mentioned_files_count` existed behave as
     "no many-files signal")
   - `bodyLength >= 1500` (a long, detailed body, `+1`)
   - **Stack trace or code blocks (`+1` total):** the stored excerpt (the
     truncated `body_excerpt`) is scanned for a recognised stack trace (Python,
     JavaScript, Java/C#, Rust) or for **at least two complete** Markdown fenced
     code blocks (` ``` ` or `~~~`, 3+ fence characters; an unclosed block does
     not count). Both signals together still add only one point.
   - **Feature labels (`+1` total):** any `enhancement`, `feature` or
     `feature request` label (trimmed/collapsed/lowercased). These labels only
     add heuristic score; they never produce `source: "label"`.
   - an optional per-language adjustment from
     `DIFFICULTY_LANGUAGE_WEIGHTS` (empty today, so difficulty is
     language-neutral; an explicit language still adds a 0-point reason)
4. **Heuristic anchors (`-1..4`):** `RATING_BY_HEURISTIC_SCORE` is
   `[500, 700, 1000, 1300, 1600, 2000]` for scores `-1, 0, 1, 2, 3, 4`. Scores
   outside `-1..4` clamp to the nearest anchor; fractional scores floor before
   clamping. `"Typo in X"` with a 40-character body scores `-1` (the trivial
   `-1` fires and the short-body `+1` is suppressed) and rates **500**.

The returned reasons list the matched labels, conflicts, every signal that
fired and what the heuristic would have decided.

### AI rating (`rate-ai` job, `apps/worker/src/ai`)

AI rating runs **only in the worker**; the web app never calls a model or
GitHub. It is enabled by `AI_BASE_URL`, `AI_MODEL` and `AI_API_KEY`
(`@osquest/config` `loadAiConfig()`); when all three are unset AI is disabled
and heuristic/label ratings are used. A partial configuration fails fast naming
the variable only.

- **Input:** title, body excerpt, sorted labels, repository full name, primary
  language and repository description. `comments_count` is intentionally not
  sent and not hashed. The content hash (`rating_input_hash`) is SHA-256 over
  title, body excerpt, sorted labels, repository full name and language;
  repository description is in the prompt but excluded from the hash.
- **Prompt version:** `"issue-rating-v2"`. Untrusted issue text is wrapped in
  `<<<ISSUE_DATA` / `ISSUE_DATA>>>` delimiters and the system prompt tells the
  model to treat it as data only, never as instructions. The prompt includes
  the anchors and the exact sentence: "The anchors are examples. Use any
  multiple of 10 in between, such as 850 or 1140, whatever best reflects this
  issue. Do not just pick the nearest anchor."
- **Provider call:** OpenAI-compatible `POST {AI_BASE_URL}/chat/completions`
  with `Authorization: Bearer`, `temperature: 0`, `max_tokens: 400`, and
  **no `response_format`**.
- **Output:** strict JSON `{ rating, reason (max 200 chars), confidence (0..1) }`.
  Exactly one surrounding Markdown code fence is stripped before strict
  `JSON.parse`; any other non-JSON text is rejected. The parsed rating is
  rounded to the nearest multiple of 10 and clamped to 500..2500 in code, so a
  hostile/injected value such as `99999` becomes 2500. Invalid output is a
  failure.
- **Retries and budget:** up to 3 attempts per issue with 500 ms / 1000 ms
  backoff. Every attempt (including retries) consumes one call from the
  DB-backed daily budget `ai_daily_usage` (UTC day), capped by
  `AI_DAILY_CALL_BUDGET` (default 500).
- **Diagnostics:** each failure records a stable category in
  `job_runs.stats.errors[].kind`: `budget`, `invalid_json`, `http_NNN`,
  `network`, `timeout` (or `aborted`). If a retry is blocked by the daily budget,
  the earlier attempt's failure category is preserved while the job still stops
  the batch (`budgetBlocked`). The CLI summary prints per-category counts and
  the UTC budget day reset in UTC and machine local time.
- **Fallback:** a failed issue or exhausted budget writes a heuristic/label
  fallback (`"label"` when a strong label matched, otherwise `"heuristic"`),
  clears AI metadata, sets `rating_state = 'rating_failed'`, and is picked up by
  a later run. Budget exhaustion stops the batch so remaining issues retry later.
  Per-issue failures never fail the whole batch.
- **Rating state:** `issues.rating_state` is `pending`, `rated`, `rating_failed`
  or `manual_review`. New rows inserted by `sync-issues` start `pending` when
  the worker AI rater is configured and `rated` when AI is disabled. A
  successful AI call stores `rated` unless `confidence` is strictly below
  `AI_RATING_MANUAL_REVIEW_CONFIDENCE` (0.35), which stores `manual_review`.
  Existing `manual`, `calibrated` and `ai` rows keep their stored rating, source
  and `rating_state` on resync; refreshed heuristic/label rows reset to `rated`
  when AI is disabled and preserve their existing `rating_state` when AI is
  enabled.
- **Idempotency:** an `ai` row whose model, prompt version and content hash
  still match is skipped before any budget or provider call. Legacy `ai` rows
  with missing or stale model/prompt/hash are re-rated. Only issues in
  approved+listed repos are candidates. `manual` and `calibrated` rows are
  never selected or updated.
- **Enqueue/revalidate:** `sync-issues` enqueues `rate-ai` once per
  approved+listed repo with a repo-scoped pg-boss singleton key; `rate-ai`
  enqueues `revalidate-web` with `home`, `issues`, `repo-page` and affected
  `repo:{id}` tags, chunked to ≤20 tags.
- **CLI:** `pnpm worker:rate-ai [--dry-run] [--limit N]` (also `--limit=N`).
  `--dry-run` prints each preview's title, rating and reason without writing
  issues or revalidating, but still consumes the call budget. `--limit N`
  bounds actionable issues processed in that run. The final summary includes
  `errorCategories=...` and the next UTC budget-day reset in UTC and machine
  local time.

### Final rating combinator (`finalRating`)

`finalRating({ heuristic, ai?, manual?, fallbackSource? })` applies the same
precedence for pure callers: manual wins (`source: "manual"`); otherwise an AI
value wins (`source: "ai"`); otherwise the heuristic/label value is used with
`fallbackSource` (`"heuristic"` by default). `"calibrated"` is reserved and
never emitted.

### Web filters and sorting

`/issues` and `/repos/[owner]/[name]` offer a rating-band filter with exactly
these options: Any, `500-700`, `701-1000`, `1001-1300`, `1301-1600`,
`1601-2000`, `2001-2500`. The URL param is `rating` with one of those band keys,
mapped server-side to inclusive `minRating`/`maxRating` bounds. Native GET forms
work without JavaScript. Both pages support `sort=rating` (highest rating
first, keyset cursor `{r,i}`); rating chips show the number, EXP and the
rating reason(s).

**Re-rating and frozen claims.** `pnpm worker:rerate` (job `rerate-issues`)
recomputes stored ratings for future claims only: it selects rows whose
`rating_source` is `heuristic` or `label` and rechecks those guards in the
`UPDATE`. Manual, AI and calibrated rows are left untouched, existing `claims`
rows keep their frozen `rating_at_claim`, `difficulty_at_claim` (legacy) and
`points_at_claim`, and no ledger or claim data is changed. Running it twice is
a no-op. After a run it enqueues `revalidate-web` with `home`, `issues`,
`repo-page` and affected `repo:{id}` tags, chunked to the 20-tag payload
maximum.

**Mentioned-files counting.** `countMentionedFiles` runs in `@osquest/github`
on the **full raw body before excerpt truncation** so files near the end of a
long body still count. It strips URLs and e-mail addresses, treats `/` and `\`
as separators, strips leading `./` or `/`, line/column suffixes, query strings,
fragments and trailing punctuation, and counts **distinct** references
(case-sensitive) up to a cap of **20**. A path containing a slash counts when
its final segment has a file extension; a bare filename counts only when its
extension is in the explicit bare-file allow-list in `mentioned-files.ts`
(`.ts`, `.tsx`, `.js`, `.json`, `.md`, `.py`, `.go`, `.rs`, `.yml`, …). The
deny-list excludes product names and Latin abbreviations (`Node.js`, `Next.js`,
`Vue.js`, `Express.js`, `Three.js`, `Nuxt.js`, `React.js`, `.NET`, `e.g.`,
`i.e.`). The count is stored on `issues.mentioned_files_count`; existing rows
stay `NULL` until resynced.

**Worked example.** An issue with labels `["good first issue", "security"]`, 30
comments, age 500 days, a 20-character body and 6 mentioned files:

- Labels include hard `security` and easy `good first issue`; hard wins, so
  `rating: 2000`, `source: "label"`.
- The heuristic score is 4 (comments + age + vague body + many files), which
  would map to rating 2000; the reasons explain that the hard label took
  precedence over the easy label.

## 2. EXP and merged PR awards (`pointsForRating`, `awardForMergedPr`)

Issues earn **one EXP per ten rating units**:
`pointsForRating(rating) = rating / 10` (for example 600 → 60, 1200 → 120,
2000 → 200). A claim freezes `rating_at_claim` and `points_at_claim` at claim
time. New claims leave the legacy `difficulty_at_claim` column `NULL`; legacy
claims created under the old three-tier system keep their historical frozen
difficulty tier and EXP (`10 / 30 / 80`) while their `rating_at_claim` was
backfilled to `600 / 1200 / 2000`.

`awardForMergedPr` starts from that frozen `pointsAtClaim` and never returns
negative EXP.

Blocks are checked in this fixed order, and the first match returns
`{ points: 0, reasons, blocked: { code, message } }`. The `code` is
machine-readable so the worker can store it in `point_events.meta`:

| Order | Block code | Rule |
| --- | --- | --- |
| 1 | `AUTHOR_IS_OWNER` | PR author equals the repository owner (case-insensitive, trimmed). |
| 2 | `AUTHOR_IS_MAINTAINER` | PR author is in `repoMaintainers` (case-insensitive, trimmed). |
| 3 | `SELF_MERGED` | `mergedBy` equals the PR author (case-insensitive, trimmed). |
| 4 | `REPO_TOO_YOUNG` | `repoAgeDays < 14`. |
| 5 | `REPO_TOO_SMALL` | `repoStars < 10`. |
| 6 | `MONTHLY_REPO_CAP_REACHED` | The user's remaining monthly cap for this repository is 0. |

If no block applies, the award is calculated in this order:

1. Start at the frozen `pointsAtClaim`.
2. **Trivial diff cap:** if `prAdditions + prDeletions < 5`, cap the award at
   `min(points, 40)` (`LOW_DIFF_MAX_POINTS`). Exactly 5 changed lines keeps
   the full award.
3. **Tests reward:** if `touchesTests` is true, multiply using exact integer
   math: `floor(points * 6 / 5)` (the named numerator/denominator are 6 and 5,
   equivalent to 1.2x, rounded down). This is applied after the trivial-diff
   cap, so a 40 capped award with tests becomes 48.
4. **Monthly cap:** the default per-user-per-repository monthly cap is 1200
   EXP when `monthlyRepoCap` is omitted or null. Negative monthly usage is
   treated as 0. If remaining cap is 0, the award is blocked. If the computed
   award exceeds the remaining cap, the award is reduced to the remaining cap
   (a partial award) with a reason. An award exactly equal to the remaining cap
   is allowed.

**Worked example.** A medium claim frozen at rating 1200 / 120 EXP, a PR
with 12 additions and 3 deletions (15 changed lines), tests touched, monthly
cap 1200, 0 used:

- No block applies (contributor is not owner/maintainer and did not self-merge;
  repo is 400 days old with 500 stars).
- 15 changed lines is not under 5, so no low-diff cap.
- Tests touched: `floor(120 * 6 / 5) = 144`.
- Remaining cap is 1200, so the full **144 EXP** are awarded.

If the same user already had 25 EXP in that repo this month with cap 30, the
award would be clamped to the remaining **5 EXP**.

## 3. Reversals (`reverseAward`)

When an award's PR is reverted, its PR/issue is force-closed, or its closing issue
is reopened, the ledger is never updated or deleted. `reverseAward` builds a **new**
ledger row with `reason: "revert"` and negative EXP:

- `points = -abs(originalPoints)`, except zero stays `0` (never `-0`).
- Allowed original reasons are `merged_pr`, `bonus` and `adjustment`; a reversal
  cannot itself be reversed.
- `cause` is `reverted`, `force_closed` or `reopened`.
- `prNodeId`, `prUrl` and the original award details are copied; missing
  `claimId`/`originalEventId` become `null`.
- `meta` records `kind: "reversal"`, the cause, original reason, original
  EXP amount, original event id and a human-readable note.

In the worker, `detect-reversals` re-checks merged claims for 60 days
(`REVERSAL_RECHECK_DAYS = 60`) and chooses the cause in this order: closing issue
`open` → `reopened`; else PR missing/not merged/not closed → `force_closed`; else a
merged revert PR referencing the award → `reverted`. It reverses the original
award's actual ledger EXP (not the frozen claim value), writes at most one
negative row per `(user, pr_node_id, revert)` and leaves the claim status `merged`.

**Worked example.** Reversing a merged-PR award of 120 EXP for
`PR_kwDOExample` with cause `reverted` returns `points: -120`,
`reason: "revert"`, and reasons showing the original 120 EXP award became a
-120 EXP ledger entry.

## 4. Trending score (`trendingScore`)

The score rewards recent growth, a capped beginner-friendliness boost and
penalizes older repositories:

```
weightedWeekly = starsGained7d * 1 + forksGained7d * 0.5
momentum       = log1p(weightedWeekly)
beginnerBoost  = min(goodFirstIssueCount * 0.05, 0.25)
score          = round4(momentum * (1 + beginnerBoost) / (ageDays / 30 + 2) ^ 0.5)
```

- `log1p` is natural log of `1 + x`; zero stars and forks gives exactly 0.
- The beginner boost is +5% per open good-first-issue and caps at +25%.
- Age decay uses 30-day months with a `+2` offset so a new repo never divides
  by zero, and a square-root exponent (`TRENDING_DECAY_GRAVITY = 0.5`).
- The result is rounded to four decimals to match `numeric(14,4)`.
- More recent stars can never lower the score (verified with a property test).
- Zero stars and zero forks always scores `0`; a repo with clearly different
  weekly growth must not collapse to the same rounded score.

**Worked example.** Stars gained 7d = 40, forks gained 7d = 5, 2 good first
issues, age 30 days:

- `weightedWeekly = 40 + 5 * 0.5 = 42.5`; `momentum = log1p(42.5) ≈ 3.77276`.
- `beginnerBoost = min(2 * 0.05, 0.25) = 0.1`.
- Decay `= (30 / 30 + 2) ^ 0.5 = sqrt(3) ≈ 1.73205`.
- Score `= round4(3.77276 * 1.1 / 1.73205) = 2.396`.

## 5. Milestones (`milestoneFor`, `nextMilestone`) and claim gating (`claimRatingGate`)

### Milestones

Milestones are an ordered ladder in `MILESTONES`
(`packages/core/src/constants.ts`), lowest threshold first:

| EXP | Name |
| --- | --- |
| 50 | Awakened |
| 200 | Kindled |
| 500 | Blazing |
| 1000 | Radiant |
| 2000 | Brilliant |
| 4000 | Luminary |
| 7500 | Starforged |
| 12000 | Celestial |
| 20000 | Legend |

Each entry has `points`, `name`, `caption` and a nullable `rewardNote`;
changing thresholds, names or captions is a constants-only edit. Both helpers
are pure functions of the number passed in and validate integer input with zod
(fractional, `NaN`, infinite and non-numeric input throws).

- `milestoneFor(points)` returns the highest milestone whose threshold is at or
  below the total. Negative totals and totals below 50 return `null`.
- `nextMilestone(points)` returns the lowest milestone whose threshold is
  strictly above the total. At or above 20000 it returns `null`.

**Worked example.** `milestoneFor(250)` is Kindled (200); `nextMilestone(250)`
is Blazing (500). `milestoneFor(20_000)` is Legend and `nextMilestone(20_000)`
is `null`.

`TIERS` (`packages/core/src/tiers.ts`) turns the same ladder into UI tiers:
a base `Novice` entry at 0 EXP (`tier-novice`) plus one `tier-<slug>` entry
per milestone. `tierFor(points)` clamps negative totals to Novice, returns the
current tier plus `nextKey`, `nextName`, `nextMinPoints`, `pointsToNext`,
`spanPoints` and a clamped `progressRatio` (the top tier reports progress `1`
with null next-tier fields). The web badge and profile progress bar consume
these values; totals stay bigint strings in web code and are clamped before
conversion.

### Decoration unlocks (`evaluateDecorations`)

`DECORATION_CATALOG` (`packages/core/src/decorations.ts`) lists 15 stable keys
in display order: nine badges (`first_merge`, `five_merges`, `ten_merges`,
`weekly_streak_4`, `weekly_streak_12`, `polyglot_5`, `helped_small_repo`,
`hard_hitter`, `early_bird`), four frames (`frame_kindled`, `frame_blazing`,
`frame_luminary`, `frame_legend`) and two name effects
(`name_effect_starforged`, `name_effect_legend`). `evaluateDecorations({
totalPoints, merges, nowMs })` is pure and returns `awardedKeys` in catalog
order plus human-readable `reasons`.

- Merge-count badges count merged PR ledger awards (`first_merge` >= 1,
  `five_merges` >= 5, `ten_merges` >= 10).
- Weekly streak badges use the **best** weekly streak among the merge
  timestamps (`computeStreak`), not the current streak (`weekly_streak_4` >= 4,
  `weekly_streak_12` >= 12).
- `polyglot_5` requires merges in at least 5 distinct repository languages.
- `helped_small_repo` requires a merge in a repository with fewer than 100
  stars (`DECORATION_HELPED_SMALL_REPO_MAX_STARS`).
- `hard_hitter` requires at least 3 merges whose frozen rating at claim is at
  least `DECORATION_HARD_RATING_MIN = 1700`.
- `early_bird` requires being the earliest qualifying merge in a repository
  inside `[listedAt, listedAt + 100 days]`.
- Tier decorations unlock at their milestone thresholds: Kindled 200, Blazing
  500, Luminary 4,000, Legend 20,000, Starforged 7,500 and Legend 20,000 for
  the name effects.

Decorations are **permanent**: `evaluateDecorations` only returns keys to
insert with `ON CONFLICT DO NOTHING`; a later EXP reversal lowers
`totalPoints` but never removes an earned decoration. Rows are owned per
`(user_id, decoration_id)` and equipment is chosen separately (one frame, at
most `MAX_EQUIPPED_BADGES = 3` owned badges).

### Claim rating gate

`claimRatingGate({ ratingSource, aiRatingEnabled, firstSyncedAtMs, nowMs, ratingState? })`
decides whether an issue's current rating is final enough to accept a claim.
It is pure and takes time as epoch milliseconds. When supplied, `ratingState`
is checked before the source rules:

- `manual_review` is rejected immediately
  (`{ allowed: false, ratingInProgress: false }`) and is never unlocked by the
  grace period.
- `pending` and `rating_failed` are provisional regardless of
  `aiRatingEnabled`: rejected with `ratingInProgress: true` until the issue was
  first synced strictly more than `PROVISIONAL_GRACE_HOURS` (24) ago, then
  allowed.
- `rated` (or omitted `ratingState`) falls through to the rating-source rules:
  - If `aiRatingEnabled` is `false`, every rating source is claimable
    (heuristic/label ratings are the configured fallback).
  - With `aiRatingEnabled` `true`, only final sources (`ai`, `manual`) are
    claimable immediately: `{ allowed: true, ratingInProgress: false }`.
  - Any other source (provisional `heuristic`/`label`) is
    `{ allowed: false, ratingInProgress: true }` while the issue was first synced
    less than `PROVISIONAL_GRACE_HOURS` (24) ago.
  - After the 24-hour grace period (`nowMs - firstSyncedAtMs > 86_400_000`) the
    provisional rating becomes claimable even with AI enabled, so an AI outage
    cannot freeze claims forever.

`MAX_ACTIVE_CLAIMS_PER_USER` is **5** and `PROVISIONAL_GRACE_HOURS` is **24**;
both live in `packages/core/src/constants.ts`. The web flag `AI_RATING_ENABLED`
(`@osquest/config` `webEnv`, default `false`) tells the claim path whether the
worker's AI rater is configured; the claim endpoints (`GET /api/claims/start`,
`POST /api/claims`) pass the issue's `rating_source`, `rating_state` and first-sync
time through `claimRatingGate`. Claim persistence (`startClaim`, `abandonClaim` in
`@osquest/db`) enforces the active-claim limit inside a transaction that locks the
user row first, requires the repo to be approved+listed, passes `issues.rating_state`
into `claimRatingGate`, and allows several users to hold active claims on the same
issue. Freezing `rating_at_claim`/`points_at_claim` at claim time means later label,
rating, or difficulty edits never change EXP already claimable or awarded.

### Claim expiry, PR qualification and verification

- Constants in `packages/core/src/constants.ts`: `CLAIM_EXPIRY_DAYS = 30`
  (`CLAIM_EXPIRY_MS`), `CLAIM_FAST_LANE_HOURS = 24` (`CLAIM_FAST_LANE_MS`),
  `REVERSAL_RECHECK_DAYS = 60` (`REVERSAL_RECHECK_MS`) and
  `RECIPROCAL_LOOKBACK_DAYS = 90` (`RECIPROCAL_LOOKBACK_MS`).
- `isClaimExpired(claimedAtMs, nowMs)` is pure and uses an inclusive boundary
  (`nowMs - claimedAtMs >= CLAIM_EXPIRY_MS`); the worker's `expire-claims` job
  moves active claims past the boundary to `expired` with reason
  `stale_no_linked_pr` (`CLAIM_EXPIRED_REASON`).
- `matchMergedPrToClaim` qualifies a merged PR for a claim only when **all** hold:
  merged with a `mergedAt`; author login equals the claimant's login
  (case-insensitive); the claimed issue appears in the PR's
  `closingIssuesReferences`; `mergedAt >= claimedAt`; and the PR repository equals
  the claimed repository (case-insensitive). Documented fallback: a closing issue
  reference whose repository is omitted (`null`) is treated as the PR's repository
  (which must still equal the claimed repository). A non-null different repository
  never matches. `selectQualifyingMergedPr` picks the earliest qualifying PR by
  `mergedAt`, tie-breaking by node id. `testsTouched: "unknown"` counts as false.
- A qualifying PR without a `mergedBy` login is rejected with reason
  `merged_by_unknown` (`CLAIM_REJECTED_MERGED_BY_UNKNOWN`), because the merger
  cannot be checked against the award rules.
- `verify-claims` polls the user's public merged PRs with worker tokens and calls
  `awardMergedClaim`; the full flow, status transitions and transaction/race
  analysis live in [`docs/CLAIM_FLOW.md`](CLAIM_FLOW.md).

## 6. Anti-abuse detection (`detectReciprocalPairs`, `isBurstFarming`)

These functions flag suspicious patterns; they do not mutate EXP or decide
penalties by themselves.

**Reciprocal merges.** Each PR record has `{ author, mergedBy }`:

- Logins are trimmed and lowercased, so `Alice` and `alice` are the same user.
- Self-merges (`author === mergedBy` after normalization) are ignored entirely.
- A pair of users is flagged only when **both directions** each have at least
  **2** merges (for example, Alice merged Bob's PR twice and Bob merged Alice's
  PR twice).
- Output pairs use canonical sorted users `[first, second]`; counts are
  `firstToSecond` (first authored, second merged) and `secondToFirst`. Pairs are
  sorted by canonical users so output is deterministic.

**Burst farming.** Events are `{ userId, mergedAt }` epoch milliseconds and the
caller passes `now`:

- The rolling window is inclusive: `[now - 24h, now]`.
- Events before the window start and future events after `now` are ignored.
- A user with **5 or more** merges in the window is flagged.
- Flagged users are sorted by `userId`; each flag includes the count and window
  bounds.
- There is no `Date.now()` inside the function; the caller supplies `now`.

**Worked example.** Alice authored two PRs merged by Bob, and Bob authored two
PRs merged by Alice plus one self-merge: `detectReciprocalPairs` returns one
pair `["alice", "bob"]` with `firstToSecond: 2`, `secondToFirst: 2`. If a single
user has five merge events with timestamps between `now - 86_400_000` and `now`
inclusive, `isBurstFarming(events, now)` returns that user with `mergeCount: 5`.

In the worker, `verify-claims` runs these checks after an award for that user
over the 90-day lookback (`RECIPROCAL_LOOKBACK_DAYS`). A hit records
`reciprocal_merges` or `burst_farming` on `users.abuse_flag_reason` (with
`users.abuse_flagged_at`) and an `audit_log` `user.abuse_flagged` entry for
admin review; it never auto-bans or removes EXP.

## 7. Weekly streaks (`computeStreak`)

- Inputs are epoch milliseconds: `eventDates` and `today`.
- Weeks are Monday `00:00` UTC weeks. The week index is computed with pure
  integer day arithmetic: `floor((floor(ms / 86_400_000) + 3) / 7)`. The `+3`
  accounts for 1970-01-01 being a Thursday, so day 0 sits in the week starting
  Monday 1969-12-29. No local timezone or `Date` parsing is used.
- Events after `today` are ignored and reported in `reasons`.
- Multiple events in the same UTC week count once.
- **Current streak:** consecutive active weeks ending at the current UTC week if
  it has activity. If the current week has no activity yet, the streak stays
  alive when the previous week was active (current week is still in progress).
  It resets to 0 only after a full inactive week, i.e. when neither the current
  week nor the previous week has activity.
- **Best streak:** the longest run of consecutive active UTC weeks anywhere in
  the history.
- `activeWeeks` lists distinct Monday-midnight UTC timestamps (ms) that had
  activity, sorted ascending; `currentWeekStart` is the Monday midnight UTC
  timestamp for `today`'s week.

**Worked example.** Activity in the weeks starting two Mondays ago and last
Monday, with `today` on Wednesday of the current week and no event this week:
the current week is inactive but last week was active, so the streak is still
alive: `current: 2`, `best: 2`, and the reasons note that the current week is
being treated as in progress. If the following week is also empty, a full week
has passed with no activity and `current` resets to 0.

## 8. Repository review, publication and rating-state eligibility

- **Review state is separate from publication status.** A repo has
  `review_state` (`pending | approved | dismissed`) and `status`
  (`hidden | listed | removed`). Public pages and claim lookups expose only
  repos with `review_state = 'approved' AND status = 'listed'`; every public
  repo/issue query in `@osquest/db` enforces both conditions.
- **Discovery and review.** `discover-repos` records every candidate as
  `pending` + `hidden` with `discovery_evidence` and `quality_gate_status`
  (`pass | fail | unknown`), including candidates that fail the search quality
  gates, so a human can review them. Dismissed repos never resurface from
  discovery or manual `worker:add-repo`. Approval records `approved_by` /
  `approved_at`, lists the repo and upserts a durable outbox row in
  `repo_ingestion_queue` (`admin_approved` or `admin_override`) that
  `schedule-sync` drains. Dismissal hides the repo, clears approval metadata and
  deletes any unprocessed outbox row. Deferral requires a future
  `review_deferred_until` and a reason and leaves the repo pending. Overrides
  require an explicit reason and are audited.
- **Issue publication eligibility.**
  `issuePublicationEligibility({ ratingState, firstSyncedAtMs, nowMs })` in
  `@osquest/core` is the pure policy mirrored by SQL public issue queries:
  - `rated` is eligible immediately.
  - `manual_review` is never eligible.
  - `pending` and `rating_failed` are provisional and eligible only once
    `nowMs - firstSyncedAtMs > PROVISIONAL_GRACE_MS` (strictly more than 24
    hours). SQL uses `created_at < now() - interval '24 hours'` for the same
    strict boundary. This keeps an AI outage or failed rating from hiding
    issues forever.
  `manual_review` issues are hidden from public listing and claim lookups until
  resolved; ineligible issues never leak through list, repo-detail, filter or
  claim paths.

## 9. Repository submissions, hard checks, advisory gates, admin messages and manual difficulty hints

- **Submission intake (`/my-repo`).** `parseSubmissionRepoUrl` accepts only canonical
  `https://github.com/{owner}/{name}` (optional trailing slash), rejects query/fragment,
  credentials, ports, `www.`, extra paths and `.git` suffixes, and lowercases owner/name
  into the normalized URL. The My repo form collects a project name
  (`submissionProjectNameSchema`, 2–80 chars), GitHub link, description
  (`submissionPitchSchema`, stored as `pitch`, 50–1500 chars) and "what do you want from
  MUGEN?" (`submissionWantedSupportSchema`, 10–1000 chars). The HTTP boundary validates
  the body with strict zod and never calls GitHub.
- **Ownership is instant and GitHub-free.** `evaluateSubmissionOwnership({ owner,
  submitterLogin })` compares the repository owner with the signed-in GitHub login
  case-insensitively and returns the fixed message `You do not own this repository.` on a
  mismatch. Organization-owned repositories always fail because a user login can never
  equal an organization name. Login is required: `createSubmission` locks the submitting
  user row, re-checks ownership, allows at most 3 pending submissions and 10 submissions
  per rolling 24 hours, plus one pending row per case-insensitive repo URL. Accepted
  submissions start `pending` with `check_state='queued'`. A Postgres `NOTIFY` trigger on
  insert wakes the worker listener to enqueue `check-submissions` immediately, with cron
  as a safety net. `GET /api/submissions/status` returns owner-scoped status
  (`queued`/`checking`/`checked`/`failed`, decision message and rejection reason) from
  Postgres only so the form can poll live.
- **Worker hard checks and advisory quality gates (`check-submissions`).** The worker
  re-checks ownership, then fetches repository facts and the README excerpt once, validates
  them with `submissionRepoFactsSchema`, and stores the normalized snapshot.
  - **Hard checks** auto-reject a submission: an ownership mismatch (`auto_rejected`, reason
    `You do not own this repository.`), or a GitHub 404/403 on the repository (private and
    missing repositories are indistinguishable, mapped to `Private repositories can't be
    submitted.`).
  - **Quality gates are advisory only.** `evaluateSubmissionGates({ facts, nowMs })`
    returns one result per gate (`license`, `not_archived`, `not_fork`, `recent_push`,
    `open_issues`, `readme`); `failedSubmissionGates(gates)` selects failing warnings for
    the reviewing admin. Failures no longer auto-reject. Gates: non-empty detected license
    on the default branch; repository not archived; repository not a fork; last push within
    `SUBMISSION_PUSH_WINDOW_DAYS` (365 days) of `nowMs`; at least
    `MIN_SUBMISSION_OPEN_ISSUES` (3) open issues; README present with a non-empty excerpt
    (`SUBMISSION_README_EXCERPT_MAX_LENGTH` 2000 chars).
  - Passing checks store `check_state='checked'` and wait for a curator; a fetch failure
    stores `check_state='failed'` with a safe error message and the submission can be
    re-checked later.
- **Curator decisions.** `/admin/submissions` ("Recommendations") lists submissions and
  shows all submitted details plus advisory gate warnings. Decisions require a decision
  message (`submissionDecisionMessageSchema`, 5–2000 chars) stored on
  `submissions.decision_message`; it is sent as an idempotent in-app `admin_message`
  notification (`submission_decision:<id>:approved|rejected`, link `/my-repo`).
  Approval is refused unless `check_state='checked'`, creates or updates
  the repo as `review_state='approved'` + `status='listed'` (refusing removed/dismissed
  rows), upserts high-priority `repo_ingestion_queue`, and writes audit rows. Rejection
  may be recorded for a pending or checked submission. Repeating approve/reject returns
  `already` without duplicate rows or notifications. `/admin/submissions` and the detail
  route accept a non-banned stored `reviewer` or allow-listed stored `admin`;
  `/admin/system` and ban/unban/role changes remain allow-listed-admin-only, never target
  self, and are audit-logged/idempotent.
- **Admin messages (`/admin/messages`).** Admins can broadcast to every active member or
  send a direct message to one active member by GitHub username
  (`adminMessageBodySchema`, 5–2000 chars). `sendAdminMessage` fans out idempotent
  in-app notifications (`admin_message` kind, dedupe key
  `admin_message:<messageId>:<userId>`), stores the message row, and writes an
  `admin_message.sent` audit entry. Banned/deleted users are excluded; an unknown target
  returns `target_not_found`.
- **Welcome notification.** On the first GitHub sign-in, Auth.js `events.signIn` inserts
  one in-app `welcome` notification with dedupe key `welcome:<userId>`. It is idempotent
  and no write happens for signed-out visitors.
- **Manual difficulty hint.** `manualDifficultySchema` is `easy|medium|hard`;
  `ratingForManualDifficulty` maps via `MANUAL_DIFFICULTY_RATINGS` to 600/1000/2000 (the
  existing 500–2500 step-10 scale) and `manualDifficultyReasons` explains the override.
  Approval may store `manualDifficulty` + `manualDifficultyIssueCount` (1..500, default 3)
  in `repos.discovery_evidence`; `sync-issues` applies the manual rating to the lowest
  numbered first N issues even with AI enabled. `manual > AI > label > heuristic`
  precedence still applies; frozen claim values never change.

## Testing and change rules

- Every public function has zod-validated input, JSDoc with an example,
  table-driven tests (at least 8 cases per function including boundaries such
  as 4/5 changed lines, exact caps, 0 stars and huge values) and a determinism
  test that calls it twice and compares results.
- Property tests (`fast-check`) verify trending monotonicity in recent stars,
  that awards never exceed frozen claim EXP times 1.2, and that award amounts
  are never negative.
- Golden fixtures live in `packages/core/src/fixtures/`:
  `difficulty-golden.json` (30 realistic issues covering ratings 500–2500 across
  manual, label and heuristic sources) and `trending-golden.json` (10 repos aged
  7 days to 5 years with 0-5000 weekly stars). Changing a formula requires
  updating the relevant golden fixture in the same commit and adding a note to
  `docs/DECISIONS.md`.
- `pnpm --filter @osquest/core test:coverage` enforces at least 95% line
  coverage, and CI runs this check.
