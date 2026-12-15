# PART 10: Hardening and deployment

Goal: make the system safe, observable and cheap to run before real users arrive.
Depends on: all previous parts. This is the launch gate.

## A. AGENTS.md block (save as `docs/ops/AGENTS.md`)

- Production changes go through CI. No manual edits on production servers or the production database except documented break-glass steps.
- Migrations run in CI/CD before the new app version receives traffic, and every migration must be backward compatible with the previous app version (expand, then contract).
- Secrets live only in the hosting providers' secret stores. Rotate any secret that appears in a log, a screenshot or a chat.
- Every alert has a runbook entry in docs/ops/RUNBOOKS.md: symptom, likely cause, first action, escalation.
- Cost guardrails: set spend alerts on hosting, database and email providers.

## B. Agent prompt

````
ROLE
You are a senior SRE/security engineer reviewing and hardening a small production system. Read /AGENTS.md and every folder-level AGENTS.md.

TASK
Audit the whole repository, fix the gaps, and set up deployment and operations.

SECURITY HARDENING
1. Write docs/ops/THREAT_MODEL.md: assets (ledger integrity, OAuth sessions, admin access), actors (farmer, scraper, malicious submitter), and the mitigations already implemented or to implement.
2. HTTP: security headers (CSP with nonces, HSTS, X-Content-Type-Options, Referrer-Policy, Permissions-Policy), strict cookie flags, origin checks on mutating routes.
3. Rate limiting for all write endpoints and /api/revalidate. Implement a Postgres-backed token bucket (no new infra) or document a justified alternative; add global limits at the CDN edge for public reads.
4. Input handling review: confirm every route validates with zod; add tests for oversized bodies, unicode edge cases, and SQL-injection-like strings in filters.
5. Dependency and secret hygiene: pnpm audit in CI, Dependabot or Renovate, gitleaks in CI, lockfile enforcement.
6. Abuse: verify the ledger append-only trigger in production migrations, restrict the app DB role to least privilege (separate roles for web and worker), and test that the web role cannot write point_events directly.
7. Privacy: /privacy and /terms drafts that describe exactly what data is stored, an account deletion flow (anonymize the user, keep ledger rows tied to a tombstone), and a data export for the user's own data.

RELIABILITY AND OBSERVABILITY
8. Structured logging everywhere with request ids. Error tracking with Sentry (or equivalent) in web and worker, with PII scrubbing.
9. Uptime check on / and the worker /healthz. Alerts for: worker silent for 30 minutes, queue depth over a threshold, GitHub rate limit under 10 percent, DB connections near limit, failed jobs over a threshold.
10. Database: automated backups with point-in-time recovery enabled, one tested restore, connection pooling configured for serverless web (pooled URL) and direct URL for migrations and the worker.
11. Load test with k6: 200 concurrent users browsing /, /repos, /repos/[owner]/[name], /leaderboard. Record p95 latency and DB CPU in docs/ops/LOADTEST.md. Fix the top 3 bottlenecks.
12. Chaos drills (documented, run once): GitHub down, DB restart during a job, worker killed during verify-claims. Record outcomes.

DEPLOYMENT
13. Vercel for apps/web, Railway or Fly for apps/worker, managed Postgres (Neon or Supabase). Provide a deploy guide docs/ops/DEPLOY.md with environment variable matrix per environment (preview, staging, production).
14. CI/CD: on merge to main, run tests, run migrations against staging, deploy staging, run Playwright smoke, then promote to production with a manual approval. Add a one-command rollback note.
15. Preview deployments use a separate database branch or schema and never real GitHub secrets for write actions.

LAUNCH CHECKLIST
16. Produce docs/ops/LAUNCH_CHECKLIST.md covering: seed 100 curated repos, run verify-claims against 5 test accounts and real merged PRs, check sitemap in Google Search Console,
    check OG images, test the submission email path, confirm admin access from a clean browser, confirm backups, confirm alerts fire (trigger each once).

ACCEPTANCE CRITERIA
- The threat model lists at least 10 concrete threats, each linked to a mitigation or an open item with an owner.
- The web DB role cannot INSERT into point_events (tested).
- p95 under 400 ms for cached pages and under 800 ms for uncached pages at 200 concurrent users, or a written plan for each miss.
- Restoring a backup to a fresh database succeeds and the app boots against it.
- Every alert maps to a runbook entry.

PROCESS
Audit first and produce a prioritized findings list (critical, high, medium). Fix critical and high yourself, and list the rest with effort estimates.
````
