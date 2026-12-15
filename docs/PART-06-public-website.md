# PART 06: Public website (catalog, repo page, issue explorer, SEO)

Goal: the no-login, fast, shareable front door. Search engines are your main growth channel, so rendering, metadata and speed matter as much as looks.
Depends on: 02, 05. Blocks: 07.

## A. AGENTS.md block (save as `apps/web/AGENTS.md`)

- Server Components by default. Add "use client" only for interactivity (filters UI, dialogs) and keep those components small.
- Data access: only through packages/db query helpers. No GitHub calls, ever, from this app's request path.
- Filters and sort live in the URL (searchParams), validated with zod, so every view is linkable and cacheable.
- Public pages use ISR or fetch caching with tags (repo:{id}, home, issues). The worker triggers revalidation through /api/revalidate (secret-protected).
- Pagination is keyset-based. Page size 24 for repos, 30 for issues.
- Accessibility: semantic HTML, keyboard navigation, visible focus, color contrast AA, reduced-motion support.
- Performance budget: LCP under 2.5s on a mid-range phone over 4G, JS for the home page under 150 KB gzipped.
- No third-party trackers. Analytics only via a privacy-friendly script if added later.

## B. Agent prompt

````
ROLE
You are a senior full-stack engineer who cares about performance, accessibility and SEO. Read /AGENTS.md, apps/web/AGENTS.md and packages/db/AGENTS.md.
Before designing the UI, invoke any available frontend-design guidance and choose a distinctive but clean visual direction (not a generic template look).

TASK
Build the public, login-free website in apps/web.

PAGES
1. / (home): hero explaining the product in one sentence, "Trending now" grid of repo cards ordered by trending_score, and quick filters.
   Repo card: name, 2-line summary, language, stars, open issue count, beginner-issue count, license badge, last activity.
2. /repos: full catalog with filters (language, topic, license, minimum stars, has beginner issues, activity recency), sort (trending, newest listed, most stars),
   text search (Postgres full-text over name/description/summary), keyset pagination, and an empty state.
3. /repos/[owner]/[name]: summary, key facts, Maintainers section (titled "Maintainers", sourced from repo_maintainers with a note on where each came from),
   "Good for beginners" signals (response time if available, setup notes), then the list of open issues with filters (difficulty, label, sort by newest/most discussed).
   Each issue row shows title, labels, difficulty chip, points, comment count and age. The primary action is a "Work on this" button.
   In this part the button links to /api/claims/start?issue={id}, which returns 501 until part 07 ships. Build the button and loading/disabled states now.
4. /issues: cross-repo issue explorer for users who do not know which project to pick: filters (difficulty, language, label, points range), keyset pagination.
5. /about, /how-points-work (render docs/RULES.md content), /privacy (placeholder).
6. SEO: metadata per page, canonical URLs, OpenGraph images (generated with next/og showing repo name, stars, language), sitemap.xml (repos and issues are listed
   in chunks), robots.txt, JSON-LD (SoftwareSourceCode for repos).
7. /api/revalidate: POST with secret, accepts tags, calls revalidateTag. Constant-time secret compare, rate-limited, zod-validated.

DATA/CACHING
- Home and repo pages use tag-based caching with revalidate fallback (60s home, 300s repo pages).
- Query budget: every page issues at most 3 DB queries. Show the query list in the PR description.
- A stale-while-revalidate approach is fine. Never show a loading spinner for initial page content.

UI REQUIREMENTS
- Responsive from 360px up, dark and light themes via CSS variables, system preference default.
- Skeletons only for client-side filter transitions. Optimistic filter chips update the URL without full reload (use router.replace with startTransition).
- Keep component library choice small: Tailwind + a handful of accessible primitives (Radix) is acceptable. No heavy chart or animation libraries yet.

TESTING
- Unit tests for URL<->filter parsing. Playwright smoke tests: home renders seeded repos, filters change URL and results, repo page shows issues,
  keyboard-only navigation reaches the "Work on this" button, and axe finds no critical violations.
- Lighthouse CI check in the workflow with the performance budget above (warn first, enforce later).

ACCEPTANCE CRITERIA
- With the seed script data, all pages render with no client-side data fetching for initial content.
- Disabling JavaScript still lets a visitor browse repos and read issues (progressive enhancement).
- No import from packages/github anywhere in apps/web (add a lint rule or dependency-cruiser check that fails the build).
- Sitemap validates and robots.txt is correct.

PROCESS
Plan first: page map, component list, data requirements per page, and your visual direction in 5 lines. Then build home -> repo page -> catalog -> issues explorer.
````
