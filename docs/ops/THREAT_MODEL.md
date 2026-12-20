# OSQuest threat model

Reviewed 2026-12-20 for the Part 10 launch gate. Assets, actors, trust
boundaries, concrete threats, current mitigations and open owner items. This is
a working document: update it whenever a route, role, secret or external
integration changes.

## Assets

| Asset | Why it matters |
| --- | --- |
| Points ledger (`point_events`) and frozen claim rows | Awarding, ranking and payouts depend on immutable history. A forged row or mutated claim breaks trust. |
| Leaderboard / tier / decoration state | Derived from the ledger; incorrect state is visible to every visitor. |
| OAuth sessions and admin allow-list | Account takeover or admin promotion allows claims, submissions and repo publication to be manipulated. |
| Contributor and submitter PII (GitHub login, email, profile fields) | Privacy commitments in `/privacy`; legal deletion/export obligations. |
| Repository publication state (`repos.review_state`, outbox) | Unapproved/malicious repos must never be listed publicly. |
| GitHub, Resend, AI and database credentials | Direct financial and data-integrity damage. |
| Availability and cost of the public site/worker | Traffic spikes or abuse can exhaust DB, GitHub quota, email or AI budget. |

## Actors

| Actor | Capability / motivation |
| --- | --- |
| Curious visitor | Read-only browsing; may probe headers, query params and error messages. |
| Signed-in contributor (honest) | Claims issues and submits PRs; expects points and privacy controls. |
| Farmer / multi-account abuser | Wants points, leaderboard position or decorations through collusion, bursts, duplicate claims or reversals. |
| Scraper / bot | Enumerates public pages, submits forms or hammers endpoints for data or cost. |
| Malicious submitter | Submits phishing/typosquatted URLs, prompt-injection content, oversized bodies or links meant to redirect/exfiltrate. |
| Compromised contributor session/browser | Attempts CSRF, XSS or session theft against another user or admin. |
| Compromised dependency / supply chain | Injects code at install/build/runtime. |
| Insider / accidental operator | Misconfigured DB role, leaked `.env`, manual production SQL, bad migration. |
| External platform attacker | GitHub outage/rate limit, provider credential leak, brute-force against admin.

## Trust boundaries

1. **Browser ↔ Next.js (`apps/web`)**: every request; untrusted headers, cookies, JSON bodies, URL params, server-action form data.
2. **Web request path ↔ Postgres**: web may read public data and write user-facing tables only.
3. **Worker ↔ GitHub/Resend/AI providers**: worker is the only runtime holding GitHub tokens and the only caller of external write/read APIs.
4. **Worker ↔ Postgres**: worker reads public data, inserts ledger rows (append-only) and updates ingestion/verification/outbox tables.
5. **CI/CD ↔ hosting secrets**: secrets live in Vercel/Fly/Railway/Neon/GitHub Actions secret stores, never in git.
6. **Preview deployments ↔ production data**: preview must use a separate database branch and non-production credentials.

## Concrete threats and mitigations

| ID | Threat | Mitigation in repository | Status / owner |
| --- | --- | --- | --- |
| T1 | App or injection bug writes/updates/deletes `point_events` or mutates frozen claim fields | Append-only ledger triggers from `0001_guards_and_views.sql`; migration `0010_least_privilege_roles.sql` gives `osquest_web` only `SELECT` on `point_events`/`issues`/worker tables and gives `osquest_worker` only `INSERT` on `point_events`; integration test asserts `42501` for INSERT/UPDATE/DELETE as web and UPDATE/DELETE as worker; claims freeze rating/points at claim time; ledger inserts use `ON CONFLICT DO NOTHING` unique keys. | Implemented and tested in `packages/db/src/migrations.integration.test.ts`. Production must create login roles per `docs/ops/DEPLOY.md`. |
| T2 | Multi-account farming, reciprocal merges or burst awards inflate points | GitHub OAuth required; 5-active-claim cap and monthly per-repo cap in core; idempotent PR qualification (`merged_pr` unique per user/PR/reason); `detectReciprocalPairs` and `isBurstFarming` flag users via `recordAbuseFlag` + audit; banned/flagged users excluded from public profiles/leaderboards and awards reject banned users; admin review remains human-in-the-loop. | Implemented. Open: device/IP correlation is not attempted, by design; owner reviews abuse-flagged accounts. |
| T3 | Session theft, fixation or stale authorization after ban/logout/role change | Auth.js database sessions (not JWTs); OAuth tokens dropped by adapter and never persisted; strict cookie settings via `createStrictAuthCookies` (HttpOnly, SameSite=Lax, `Secure` + `__Secure-`/`__Host-` on HTTPS `SITE_URL`, 15-min PKCE/state/challenge); `getClaimActor`/`getAdminActor` reload fresh DB rows every request and fail closed for banned users; logout deletes DB session. | Implemented. Open: owner should enable GitHub 2FA on admin accounts and set an elevated-risk review of `ADMIN_GITHUB_IDS`. |
| T4 | CSRF / cross-origin mutation against claim, submission, notification, account or admin routes | Every mutating route is JSON POST only, checks canonical `Origin` against `Host` and request/`SITE_URL`, rejects `Sec-Fetch-Site` other than `same-origin`, rejects non-JSON content types, bounds body size (4 KiB–8 KiB), validates strict zod payloads, and returns `Cache-Control: no-store`. Tests cover each route family and `validateSameOriginJsonMutation`/`validateAdminMutationRequest`. | Implemented. Server actions (`/settings/account`, `/settings/profile`) rely on Next.js action handling plus fresh auth + confirmation; review when framework version changes. |
| T5 | Stored/reflected XSS via issue/repo data, submission pitch, profile fields or notification links | React escaping by default; CSP with per-request nonce, `strict-dynamic` in production, `object-src 'none'`, `base-uri 'self'`, `frame-ancestors 'none'`, `form-action 'self'`; inline JSON-LD carries the nonce; `safeNotificationHref` restricts links to relative paths; `isAllowedGitHubIssueUrl`/`PullRequestUrl` restrict external redirects; Zod length/type validation on profile/submission/notification data. | Implemented and unit-tested (`security-headers.test.ts`, `gamification.test.ts`, `claims.test.ts`). No `dangerouslySetInnerHTML` outside nonce-scoped JSON-LD. |
| T6 | CSP bypass / malicious third-party script or tracker | Production CSP allows scripts only from self/nonce and images only from self/data/blob/GitHub avatar hosts; no third-party analytics or tags; no `next/script` third-party embeds; security headers applied in `proxy.ts` to page requests; HSTS + `upgrade-insecure-requests` only on HTTPS. | Implemented. Open: test headers on the deployed Vercel preview/production URL (online scanner or curl `-I`) before launch. |
| T7 | Open redirect after login/claim or through stored notification/PR links | `validateSameOriginJsonMutation`, `resolveAuthRedirect`, `normalizeInternalCallbackUrl`/`safeCallbackUrl` reject external/protocol-relative/backslash/encoded-slash/control-char URLs; claim start redirects only to the stored GitHub issue URL validated by `isAllowedGitHubIssueUrl`; notification hrefs restricted to single-leading-slash relative paths. | Implemented and unit-tested. |
| T8 | SSRF / credential exfiltration through submitted repo URLs or user-controlled fetch targets | Web request path never calls GitHub or arbitrary URLs; submission parser validates/normalizes GitHub repo URLs with core allow-list rules and stores text; worker fetches only GitHub API endpoints for normalized owner/name; Resend/AI endpoints come only from validated config; no user-supplied fetch URL exists. | Implemented. Open: when adding previews or webhooks, re-audit SSRF before merge. |
| T9 | Prompt injection from issue text manipulates AI rating or exfiltrates data | AI rater is worker-only; untrusted issue fields are wrapped in explicit `<<<ISSUE_DATA` delimiters; prompt requires strict JSON; output parsed strictly, rounded/clamped to 500–2500 step 10; model config validates numeric/step bounds; every attempt counts against DB-backed daily budget; AI failure falls back to label/heuristic and `rating_failed`; low-confidence AI output goes to `manual_review` and is never claimable; API key is never logged. | Implemented. Open: review AI provider data-retention terms and rotate `AI_API_KEY` on schedule; monitor `rate-ai` diagnostics. |
| T10 | Brute force, form spam or cost amplification against writes and `/api/revalidate` | Postgres-backed fixed-window buckets (`rate_limit_buckets`) shared across serverless instances; per-IP and per-user limits for claims, submissions, notifications, account export/delete and admin mutations; per-IP limit on `/api/revalidate`; identifiers hashed (`sha256`, truncated) so raw IPs are not stored; bounded JSON bodies; `429` with `Retry-After`; `/api/revalidate` requires constant-time Bearer secret comparison. | Implemented and unit-tested (`rate-limit.test.ts`). Open: add CDN/WAF edge rate limits for public reads and login in the hosting provider (Vercel Firewall/Cloudflare); this is an owner/deploy task because it is not in the repo. |
| T11 | Secret leakage through logs, error reports, git history or CI | Web logger and worker pino scrub sensitive keys and free-form PII/secret text (`@osquest/core` observability); route errors log route + error type only; Sentry-compatible reporting is opt-in and sends only scrubbed summaries/context; request logs omit query strings/headers/bodies/IPs; config errors name variables only; gitleaks action + `pnpm audit --audit-level high` in CI; `.env`/`.env.test.local` git-ignored; only placeholders in `.env.example`/`.env.test`. | Implemented. Open: enable GitHub secret scanning/push protection; rotate any secret shared in chat/screenshots; review logs on first deploy. |
| T12 | Compromised npm dependency or GitHub Action | Minimal dependency set; frozen lockfile enforced in CI; `pnpm audit --audit-level high`; weekly grouped Dependabot for npm and GitHub Actions; CI permissions reduced to `contents: read`, `pull-requests: read`; actions pinned to major versions from official publishers. | Implemented; one moderate transitive advisory remains (`pnpm audit`), tracked by Dependabot/owner. Open: consider `pnpm audit --audit-level moderate` or overrides after review, and pin actions by SHA if policy requires. |
| T13 | Over-privileged DB role allows schema changes, ownership escalation or cross-table writes | Runtime roles are NOLOGIN group roles `osquest_web`/`osquest_worker` created in migration 0010; `REVOKE CREATE ON SCHEMA public FROM PUBLIC`; explicit per-table grant matrix; matviews and `pgboss` schema owned by `osquest_worker`; future public tables default SELECT-only; role integration test verifies privileges, ownership and refresh behavior. | Implemented and tested. Open: deployment must create separate login roles and store their URLs only in hosting secret stores; migration role must be a member of `osquest_worker` and have `CREATEROLE` (see DEPLOY.md). |
| T14 | Admin account takeover, allow-list drift or stale role trust | Admin access requires both stored `admin` role and current `ADMIN_GITHUB_IDS` membership; role is bootstrapped only for non-banned allow-listed users; never trusts session role; every admin mutation writes `audit_log`; admin pages `noindex`, `robots.txt` disallows `/admin`; rate-limited. | Implemented. Open: owner enforces 2FA on all allow-listed GitHub accounts, removes departed admins immediately, and audits `repo.review_*`/`user.*` entries. |
| T15 | Malicious or spam repository submissions / email abuse | Same-origin auth + Postgres rate limits; strict zod pitch/URL rules; submission queued as `pending` until worker verifies GitHub facts and core gates; admin approval required before listing; Resend outbox uses unique idempotency key, retry backoff and max attempts; `CURATOR_EMAIL` optional. | Implemented. Open: verify Resend sending domain (SPF/DKIM/DMARC), configure bounce/complaint alerts and `CURATOR_EMAIL` to a monitored inbox. |
| T16 | GitHub quota exhaustion or upstream outage breaks verification/ingestion | Token pool rotation; ETag/conditional requests cached in Postgres; `schedule-sync` quota guard pauses scheduling below 20% remaining; adaptive hot/quiet sync intervals; per-item error isolation; pg-boss retries with backoff and dead-letter queues; worker health endpoint reports DB/queue state; startup fails fast with a clear reason. | Partially implemented. Open: wire remaining-quota telemetry and the `GithubRateLimitLow` alert (see RUNBOOKS.md); owner verifies token pool size and scopes (read-only public repos is enough). |
| T17 | Account deletion breaks ledger integrity or leaves PII behind | Shipped deletion transaction deletes sessions/accounts/equipment/notifications/queued email, tombstones `users` (`deleted_at`, anonymized login/email/profile, synthetic negative `github_id`, banned-at), removes pending outbox rows, keeps UUID and immutable ledger/claims/submissions/audit; export returns the user's own stored rows without credentials; rate-limited; both UI (`/settings/account`) and API (`POST /api/account/delete`, `GET /api/account/export`). | Implemented. Open: document backup retention window (deleted PII may persist in point-in-time backups until retention expires) and add a periodic re-run if restore reintroduces a tombstone. |
| T18 | Preview, staging or local environment touches production data/secrets | Config resolves `DATABASE_URL` vs separate `TEST_DATABASE_URL` with safety guard; `pnpm dev` and `db:reset:local` refuse non-local reset; preview deploys should use a Neon branch and preview-only OAuth/Resend/GitHub credentials; production credentials only in the production environment secret store. | Process control documented in DEPLOY.md. Open: verify Vercel Preview env vars do not inherit production secrets, and enable Neon branch isolation. |
| T19 | Backup loss, accidental `DROP`/bad migration or ransomware destroys data | Daily automated backups + PITR at Neon (owner-configured); migration 0010 is additive/idempotent; restore drill in `docs/ops/BACKUPS.md`; no production manual edits; expand-then-contract migration policy; append-only ledger and soft-deletion of users. | Partially implemented: restore procedure documented and local drill recorded in BACKUPS.md; Open: enable Neon PITR/retention, configure backup-missing alert and run a hosted restore drill before launch. |
| T20 | Denial of service or runaway database cost from expensive queries/load | Keyset pagination (no OFFSET on large tables); indexed public catalog/issues/leaderboard queries with `EXPLAIN` notes; cached reads via `unstable_cache` + targeted tags; matview leaderboards refreshed by worker; per-request body limits; CDN caching/edge limits recommended; DB connection pooling on web (Neon pooler) and bounded pools (web max 10, worker max 10). | Partially implemented. Open: Vercel/Cloudflare edge rules, Neon compute autoscaling/spend cap, statement timeout and load test evidence (`LOADTEST.md`). |

## Prioritized findings (audit)

### Critical (fixed in this change)

1. **No least-privilege DB separation for ledger/web**: fixed by migration `0010_least_privilege_roles.sql` and integration test asserting the web role cannot write `point_events` (or issues/worker tables) and worker cannot mutate ledger rows. Production role creation remains a deploy step.
2. **CSP/security headers and cookie hardening missing**: fixed by nonce-based CSP in `proxy.ts` + `security-headers.ts`, strict Auth.js cookies, dynamic root layout for nonce propagation, HSTS on HTTPS.
3. **Rate limiting was process-local only**: replaced with Postgres-backed buckets shared across serverless instances for all write endpoints and `/api/revalidate`.

### High (fixed in this change)

4. **Structured logging/PII scrubbing and error tracking missing**: added pure observability helpers in `@osquest/core`, web JSON logger + route error logging + Sentry-compatible reporter + `instrumentation.ts`, worker pino scrubbing + reporter, request IDs in proxy.
5. **Account deletion/export UI and endpoints not shipped**: shipped `/settings/account`, `POST /api/account/delete`, `GET /api/account/export`, `users.deleted_at` migration `0009`, privacy/terms updates, tests.
6. **CI secret/dependency hygiene gaps**: added gitleaks, `pnpm audit --audit-level high`, reduced CI token permissions, Dependabot config, frozen lockfile enforcement (existing).

### High (open — owner/deploy action, not code)

7. **Alert delivery is not configured**: runbooks define every alert, but Vercel/Neon/Fly/Railway/Resend alert rules must be created in provider dashboards using the thresholds in `RUNBOOKS.md` and `docs/ops/DEPLOY.md`. Effort: 1–2 hours.
8. **CDN/WAF edge limits for public reads and OAuth endpoints**: add Vercel Firewall/Cloudflare rate rules (e.g., per-IP burst limits on `/`, `/repos*`, `/api/auth/*`). Effort: 1 hour.
9. **Production DB login roles + PITR/backups**: create `osquest_web_login`/`osquest_worker_login`/`osquest_migrator`, enable Neon PITR and retention, set backup-missing alert, run hosted restore drill. Effort: 1–2 hours.

### Medium (open)

10. **Production load test evidence**: k6 scenario and thresholds are documented in `LOADTEST.md`, but 200-VU results against a deployed staging URL require hosting access; local k6 binary is not installed in this environment. Effort: 1 hour on staging.
11. **GitHub remaining-quota telemetry/alert**: worker logs rate-limit events, but no health/metrics endpoint exposes remaining quota; add `GithubRateLimitLow` alert from worker logs or add quota fields to `/healthz`. Effort: 2–4 hours.
12. **AI provider data-retention/DPA review and budget alert**: optional worker feature; review provider terms, cap `AI_DAILY_CALL_BUDGET`, alert on budget exhaustion. Effort: 1 hour.
13. **Email domain verification/bounce alerts**: verify domain in Resend, SPF/DKIM/DMARC, set `CURATOR_EMAIL`, monitor delivery failures. Effort: 1 hour.
14. **Moderate transitive npm advisory**: track Dependabot PR; evaluate override/remediation. Effort: 30 minutes.
15. **Sentry DSN**: reporting is disabled until `SENTRY_DSN` is set; create projects and set the secret in Vercel/Fly/Railway. Effort: 30 minutes.
16. **Backup retention and deletion caveat**: document/implement periodic tombstone preservation if restoring older backups reintroduces deleted PII; privacy policy states retention window. Effort: 1 hour process.

## Open items summary

- Enable provider alerts, PITR, edge limits, production DB login roles, Sentry DSN, Resend domain and 2FA (owner).
- Run 200-VU k6 staging test and update `LOADTEST.md` with real p95/DB CPU.
- Run hosted restore drill and record date/RTO in `BACKUPS.md`.
- Keep threat model updated when adding routes, providers or tables.
