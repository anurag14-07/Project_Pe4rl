# PART 03: Core logic (difficulty, points, trending, anti-cheat, tiers)

Goal: all rules of the game as pure, heavily tested functions. This is the product's brain, so it must be easy to tune and impossible to break silently.
Depends on: 01. Can run in parallel with 02 and 04. Blocks: 05, 07, 09.

## A. AGENTS.md block (save as `packages/core/AGENTS.md`)

- Pure functions only. No I/O, no Date.now(), no Math.random(), no process.env. Pass time and randomness in as arguments.
- This package imports nothing from other workspace packages.
- Every tunable number lives in src/constants.ts with a comment explaining why. No magic numbers in functions.
- Each public function has: a zod-validated input type, JSDoc with an example, table-driven tests, and edge cases (nulls, zero, huge values).
- Changing a formula requires updating its golden-file tests in the same commit, and a note in docs/DECISIONS.md.
- Return explanations with results (e.g. `{ score, reasons: [...] }`) so admins can see why an issue got its tier.

## B. Agent prompt

````
ROLE
You are a senior engineer who writes clean, deterministic, well-tested domain logic. Read /AGENTS.md and packages/core/AGENTS.md.

TASK
Implement the rule engine of OSQuest as pure TypeScript.

MODULES
1. difficulty.ts
   classifyIssue(input) -> { tier: "easy"|"medium"|"hard", score: number, source: "label"|"heuristic", reasons: string[] }
   Inputs: labels, commentsCount, ageDays, bodyLength, repoLanguage, mentionedFilesCount (optional).
   Rules: strong label signals first (beginner, good first issue, easy, starter => easy; hard, complex, architecture, security, performance => hard),
   then weak signals (comments, age, vague body). Label maps are data in constants.ts so they can be extended per repo later.
   Allow a manual override that always wins.
2. points.ts
   basePoints(tier) with easy 10, medium 30, hard 80 (constants, easy to tune).
   awardForMergedPr(input) -> { points, reasons[], blocked?: reason }
   Inputs: tier-at-claim points, PR additions/deletions, touchesTests, prAuthor, repoOwner, mergedBy, repoMaintainers[], repoStars, repoAgeDays,
   userMonthlyPointsInRepo, monthlyRepoCap.
   Rules: block if author is repo owner or a listed maintainer; block if mergedBy equals author; cap points to 10 when the diff is under 5 changed lines;
   multiply by 1.2 (rounded) when tests are touched; apply per-user-per-repo monthly cap; block repos below minimum age/size thresholds.
   Return blocked with a machine-readable code so the worker can store the reason in the ledger meta.
3. reversal.ts: reverseAward(original) -> negative ledger entry data for reverted or force-closed PRs.
4. trending.ts
   trendingScore({ starsGained7d, forksGained7d, goodFirstIssueCount, ageDays }) using log-scaled momentum, a capped beginner-friendliness boost,
   and age decay (Hacker-News-style). Constants in constants.ts. Must be monotonic: more recent stars never lowers the score.
5. tiers.ts: userTier(totalPoints) -> named tier with color token and progress to next tier; rank thresholds as data.
6. antiabuse.ts: detectReciprocalPairs(prs[]) to flag two users repeatedly merging each other's PRs; isBurstFarming(events[], now) for abnormal merge rates.
7. streak.ts: computeStreak(eventDates[], today, timezone-agnostic UTC weeks) -> current and best weekly streak.

TESTING REQUIREMENTS
- Vitest, table-driven. At least 8 cases per function including boundaries (4/5 changed lines, exact cap, zero stars).
- Property tests (fast-check is allowed as the one extra dependency): trending is monotonic in recent stars; awards never exceed base*1.2; points are never negative from awardForMergedPr.
- Golden tests: a JSON fixture of 30 realistic issues with expected tiers, so formula tweaks show up as diffs.
- 95%+ line coverage for this package, enforced in CI.

ACCEPTANCE CRITERIA
- No imports of node:* APIs or other workspace packages.
- Every function is deterministic (a test calls each twice and compares).
- docs/RULES.md explains every rule in plain English, with one worked example per module, so you can explain scoring to users.

PROCESS
Plan first, list every constant you intend to define, then implement and test module by module.
````
