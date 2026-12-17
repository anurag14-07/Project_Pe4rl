# OSQuest rules

This document explains every rule in `@osquest/core` in plain English. The
package is pure TypeScript: no I/O, no clocks, no randomness, no environment
variables and no imports from other workspace packages. Time and timestamps are
always passed in by the caller, and every public function validates its input
with zod and returns `reasons` so admins and contributors can see why a decision
was made. All tunable numbers and policy data live in
[`packages/core/src/constants.ts`](../packages/core/src/constants.ts).

## 1. Issue difficulty (`classifyIssue`)

The result is `{ tier, score, source, reasons }`, where `tier` is `easy`,
`medium` or `hard`. The precedence is:

1. **Manual override always wins.** If an admin set `manualOverride`, that tier
   is used and `source` is `"manual"`.
2. **Strong labels come next.** Labels are trimmed, lowercased and internal
   whitespace is collapsed before exact matching (so `  Good   First Issue  `
   matches `good first issue`).
   - Easy labels: `beginner`, `good first issue`, `easy`, `starter`.
   - Hard labels: `hard`, `complex`, `architecture`, `security`, `performance`.
   - If both an easy and a hard label are present, **hard wins**.
   - Label decisions use `source: "label"`.
3. **Otherwise the weak heuristic score decides** (`source: "heuristic"`).
   The score starts at 0 and adds one point for each signal:
   - `commentsCount >= 10`
   - `ageDays >= 180`
   - `bodyLength < 100` (a vague or empty body)
   - `mentionedFilesCount >= 3` (when provided; null or omitted is ignored)
   - an optional per-language adjustment from
     `DIFFICULTY_LANGUAGE_WEIGHTS` (empty in v1, so difficulty is
     language-neutral; an explicit language still adds a 0-point reason)
4. **Heuristic bands:** score `0-1` is easy, score `2` is medium, and score
   `3-4` (or higher if future language weights add points) is hard.

The returned `score` is always the heuristic score, even when a label or manual
override chose the tier. `reasons` lists the matched labels, conflicts, every
signal that fired and what the heuristic score would have decided.

**Worked example.** An issue with labels `["good first issue", "security"]`, 30
comments, age 500 days, a 20-character body and 6 mentioned files:

- Labels include hard `security` and easy `good first issue`; hard wins, so
  `tier: "hard"`, `source: "label"`.
- The heuristic score is 4 (comments + age + vague body + many files); the
  reasons explain that the score would also be hard, and that the hard label
  took precedence over the easy label.

## 2. Points and merged PR awards (`basePoints`, `awardForMergedPr`)

Base points are frozen onto a claim at claim time: **easy 10, medium 30, hard
80**. `awardForMergedPr` starts from that frozen `pointsAtClaim` and never
returns negative points.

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
   `min(points, 10)`. Exactly 5 changed lines keeps full points.
3. **Tests reward:** if `touchesTests` is true, multiply using exact integer
   math: `floor(points * 6 / 5)` (the named numerator/denominator are 6 and 5,
   equivalent to 1.2x, rounded down). This is applied after the trivial-diff
   cap, so a 10-point capped award with tests becomes 12.
4. **Monthly cap:** the default per-user-per-repository monthly cap is 300
   points when `monthlyRepoCap` is omitted or null. Negative monthly usage is
   treated as 0. If remaining cap is 0, the award is blocked. If the computed
   award exceeds the remaining cap, the award is reduced to the remaining cap
   (a partial award) with a reason. An award exactly equal to the remaining cap
   is allowed.

**Worked example.** A medium claim frozen at 30 points, a PR with 12 additions
and 3 deletions (15 changed lines), tests touched, monthly cap 300, 0 used:

- No block applies (contributor is not owner/maintainer and did not self-merge;
  repo is 400 days old with 500 stars).
- 15 changed lines is not under 5, so no low-diff cap.
- Tests touched: `floor(30 * 6 / 5) = 36`.
- Remaining cap is 300, so the full **36 points** are awarded.

If the same user already had 25 points in that repo this month with cap 30, the
award would be clamped to the remaining **5 points**.

## 3. Reversals (`reverseAward`)

When an award's PR is reverted or its issue is force-closed, the ledger is never
updated or deleted. `reverseAward` builds a **new** ledger row with
`reason: "revert"` and negative points:

- `points = -abs(originalPoints)`, except zero stays `0` (never `-0`).
- Allowed original reasons are `merged_pr`, `bonus` and `adjustment`; a reversal
  cannot itself be reversed.
- `cause` is `reverted` or `force_closed`.
- `prNodeId`, `prUrl` and the original award details are copied; missing
  `claimId`/`originalEventId` become `null`.
- `meta` records `kind: "reversal"`, the cause, original reason, original
  points, original event id and a human-readable note.

**Worked example.** Reversing a merged-PR award of 30 points for
`PR_kwDOExample` with cause `reverted` returns `points: -30`,
`reason: "revert"`, and reasons showing the original 30-point award became a
-30-point ledger entry.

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

## 5. User tiers (`userTier`)

Tiers are data in `USER_TIERS`, ordered by threshold:

| Tier | Minimum points | Color token |
| --- | --- | --- |
| Novice | 0 | `tier-novice` |
| Contributor | 50 | `tier-contributor` |
| Adventurer | 200 | `tier-adventurer` |
| Veteran | 600 | `tier-veteran` |
| Legend | 1500 | `tier-legend` |

- Negative totals are treated as 0 for the tier and progress (and reported as
  0 in `totalPoints`), with a reason noting the clamp.
- A user at exactly a threshold is in that tier.
- Progress for a non-top tier reports points earned since the current tier's
  minimum, the tier's span to the next threshold, points remaining to the next
  tier, and `ratio = pointsIntoCurrentTier / tierSpanPoints` (0 to 1).
- At Legend there is no next tier; `nextTier`, `tierSpanPoints` and
  `pointsToNextTier` are `null`, and `ratio` is `1`.

**Worked example.** A user with 75 points is Contributor (50+ points). They
have 25 points into the tier, the Contributor-to-Adventurer span is 150, they
need 125 more points for Adventurer, and their progress ratio is
`25 / 150 ≈ 0.1667`.

## 6. Anti-abuse detection (`detectReciprocalPairs`, `isBurstFarming`)

These functions flag suspicious patterns; they do not mutate points or decide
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

## Testing and change rules

- Every public function has zod-validated input, JSDoc with an example,
  table-driven tests (at least 8 cases per function including boundaries such
  as 4/5 changed lines, exact caps, 0 stars and huge values) and a determinism
  test that calls it twice and compares results.
- Property tests (`fast-check`) verify trending monotonicity in recent stars,
  that awards never exceed base points times 1.2, and that award points are
  never negative.
- Golden fixtures live in `packages/core/src/fixtures/`:
  `difficulty-golden.json` (30 realistic issues with at least 8 of each tier)
  and `trending-golden.json` (10 repos aged 7 days to 5 years with 0-5000
  weekly stars). Changing a formula requires updating the relevant golden
  fixture in the same commit and adding a note to `docs/DECISIONS.md`.
- `pnpm --filter @osquest/core test:coverage` enforces at least 95% line
  coverage, and CI runs this check.
