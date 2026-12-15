# PART 09: Gamification (leaderboards, tiers, decorations, profiles)

Goal: make points feel meaningful without letting them be farmed. Build this only after the core loop (part 07) has awarded real points.
Depends on: 07. Blocks: 10.

## A. AGENTS.md block (save as `apps/web/src/features/gamification/AGENTS.md`)

- All numbers shown (totals, ranks, streaks) derive from point_events. If a view and the ledger disagree, the ledger wins and the view is wrong.
- Rank computation uses SQL window functions or materialized views, never in-memory sorting of all users.
- Decorations are awarded by deterministic rules evaluated by the worker after ledger inserts, stored in user_decorations. The UI only displays.
- Decoration visuals are SVG/CSS assets referenced by asset_ref. No user-uploaded images in v1.
- Public profiles show only public data (GitHub login, avatar, points, decorations, merged PR links). Add a profile privacy toggle.
- Leaderboards must be cacheable. Pages read from materialized views and use short revalidation.

## B. Agent prompt

````
ROLE
You are a senior product engineer building a fair, hard-to-game progression system. Read /AGENTS.md, packages/core/AGENTS.md and apps/web/AGENTS.md.
Use the frontend-design guidance for the visual language of tiers and decorations.

TASK
Implement leaderboards, tiers, decorations and profile pages.

FEATURES
1. Leaderboards at /leaderboard: tabs for All-time, This month, and by language (language = primary language of the repo for each merged claim, stored in point_events.meta).
   Columns: rank, avatar, login, tier badge, points, merged PR count. Keyset pagination and "jump to me" for the signed-in user. Monthly board resets automatically through date_trunc.
2. Materialized views: leaderboard_all_time, leaderboard_monthly (from part 02), and a per-language variant if query cost stays low (measure with EXPLAIN ANALYZE on 1M seeded ledger rows;
   if too slow, ship all-time + monthly only and document it).
3. Tiers: map points to named tiers from packages/core tiers.ts; show progress to the next tier on the profile and a small tier badge everywhere a user appears.
4. Decorations engine (worker job evaluate-decorations after ledger inserts and nightly):
   rules as pure functions in packages/core: first_merge, five_merges, ten_merges, weekly_streak_4, weekly_streak_12, polyglot_5 (merged in 5 different languages),
   helped_small_repo (repo under 100 stars), hard_hitter (3 hard issues), early_bird (first merge in a repo's first 100 listed days).
   Insert into user_decorations with ON CONFLICT DO NOTHING. Each decoration has a rarity and an SVG asset (profile frame, badge, name effect).
5. Profile page /u/[login]: avatar with equipped frame, tier, total points, streak, decoration shelf, merged PR list with repo and points, activity heatmap (last 12 months, simple SVG).
   Owner can equip one frame and up to three badges at /settings/profile and toggle profile privacy.
6. Points history for the owner: every ledger row with reason, including negative rows, so the totals are explainable.
7. Notifications (lightweight): in-app toast and optional email when points are awarded or a decoration unlocks. A user setting to mute emails.

FAIRNESS AND ANTI-FARMING IN THE UI
- Show the monthly per-repo cap to users on their points page so rules are transparent.
- Leaderboard excludes users flagged by abuse hooks until an admin clears them.
- Reversed points disappear from totals via the ledger (negative rows), with a visible history entry.

TESTING
- Unit tests for every decoration rule with boundary data. Integration tests: award points -> decoration unlocks once; revert -> totals drop but decorations are not silently removed (document the policy).
- Snapshot tests for leaderboard queries with tie-breaking (points desc, then earliest to reach the score, then login).
- Playwright: profile renders with decorations, equip flow persists, privacy toggle hides the profile.

ACCEPTANCE CRITERIA
- Leaderboard page loads in under 300 ms server time on 100k users (document the numbers).
- Ranks are stable and tie-breaking is deterministic.
- A user's displayed total always equals SUM(points) from point_events for that user.
- Decorations cannot be awarded twice and cannot be granted from the client.

PROCESS
Plan first (rules list and view definitions). Implement the leaderboard and tiers before decorations and profile polish.
````
