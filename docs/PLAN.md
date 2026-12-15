# PLAN.md: how to build OSQuest solo with coding agents

## The 10 parts, in build order

| # | Part | Folder | Depends on | Rough effort |
|---|------|--------|-----------|--------------|
| 01 | Foundation and tooling | whole repo | none | 0.5 day |
| 02 | Database schema and ledger | packages/db | 01 | 1 day |
| 03 | Core logic (difficulty, points, trending, anti-cheat) | packages/core | 01 | 1 day |
| 04 | GitHub client | packages/github | 01 | 1 day |
| 05 | Ingestion worker and job queue | apps/worker | 02, 03, 04 | 2 days |
| 06 | Public website (catalog, repo page, filters, SEO) | apps/web | 02, 05 | 2-3 days |
| 07 | Auth, claims, PR verification, points awarding | apps/web + apps/worker | 02, 03, 04, 05, 06 | 2-3 days |
| 08 | Submissions and admin review | apps/web | 02, 07 | 1-2 days |
| 09 | Gamification (leaderboards, tiers, decorations, profile) | apps/web + packages/core | 07 | 2 days |
| 10 | Hardening and deployment | whole repo | all | 2 days |

Efforts are estimates for one person using agents plus review time. They are not promises.

## Dependency picture

01 -> 02 -> 05 -> 06 -> 07 -> 08
01 -> 03 -> 05
01 -> 04 -> 05
07 -> 09 -> 10

Parts 02, 03 and 04 are independent after 01, so you can run them in parallel agent sessions.

## Milestones (cut lines so you can ship early)
- M1 "Browsable site": parts 01-06. Public catalog works, fed by real GitHub data. Shareable.
- M2 "Core loop": part 07. Login, claim, merged PR, points. This is the product.
- M3 "Platform": parts 08-09. Submissions and the game layer.
- M4 "Launch": part 10.

Do not start part 09 before M2 works end to end on real merged PRs.

## How to run a part with an agent
1. Put root AGENTS.md at the repo root once.
2. Open the part file. Save its "AGENTS.md block" at the folder path it names.
3. Start a FRESH agent session. Paste the part's prompt. Fresh context keeps agents from carrying stale assumptions.
4. Ask the agent for its plan first. Read it for 2 minutes. Correct it, then let it build.
5. Review the diff yourself. Run pnpm typecheck, pnpm lint, pnpm test.
6. Commit with the part number, e.g. "feat(part-05): ingestion worker".
7. Append any decision the agent made to docs/DECISIONS.md before moving on.

## Review checklist you apply after every part
- Does any visitor-facing code path call GitHub? (must be no)
- Is every write idempotent? Try running the job twice.
- Are all inputs validated with zod?
- Are there tests for the unhappy path, not only the happy path?
- Did the agent add dependencies you did not expect?

## Known limits to remember
- GitHub does not publicly expose repo "admins". The UI says "Maintainers" and uses top contributors, CODEOWNERS/MAINTAINERS files, and owner-verified submitters.
- GitHub gives no "stars this week". You must snapshot stars daily from day one (part 05).
- Webhooks are not available for repos you do not own, so PR verification uses polling.
- GitHub search results are capped, and search has a stricter rate limit than other endpoints. Seeding must be paced.
