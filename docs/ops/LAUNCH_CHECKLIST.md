# Launch checklist

Status legend: `[x]` done in repository and verified locally; `[~]` partially
done / procedure documented but requires hosting access; `[ ]` owner action
before public launch.

## Code and content

- [x] `pnpm typecheck`, `pnpm lint`, `pnpm test` pass locally (see final Part 10
      run). Integration tests use a separate test database.
- [x] Migrations `0000`–`0010` apply on an empty database and upgrade from the
      previous schema; role test verifies web cannot write `point_events` and
      worker cannot mutate it.
- [x] `/privacy` and `/terms` describe stored data, retention, export/deletion
      and notification providers; account export/delete work from
      `/settings/account` and APIs.
- [x] `robots.txt`, sitemap, canonical URLs, metadata, JSON-LD and OG image
      routes exist (`/opengraph-image`, repo `opengraph-image`).
- [x] CSP nonce/security headers, strict cookies, same-origin checks and
      Postgres-backed rate limits are implemented and unit-tested.
- [x] Structured logs/request IDs/PII scrubbing and optional Sentry-compatible
      error reporting are implemented for web and worker.
- [x] CI runs gitleaks, `pnpm audit --audit-level high`, frozen lockfile,
      typecheck/lint/test; Dependabot configured.
- [~] Seed contains 15 repos, 20 users and 80 issues for development; **100
      curated production repos** must be added/approved before launch (owner):
      - [ ] Curate 100 repositories with maintainer verification and quality
            gates (licenses, active, open issues).
      - [ ] Add via reviewed submissions or `pnpm worker:add-repo`, approve in
            `/admin`, then run sync/refresh and verify catalog count.
- [ ] Review dependency advisory (`pnpm audit`: one moderate transitive) and
      merge/replace via Dependabot; decide whether to add an override.
- [ ] Enable GitHub secret scanning + push protection and branch protection on
      `main` (owner).

## Verification with real accounts

- [ ] Prepare 5 test contributor accounts (separate GitHub logins, 2FA on
      owner/admin) with real merged PRs that close seeded issues.
- [ ] For each account: sign in, claim an issue, submit/merge a PR that closes
      it, wait for `verify-claims` (fast lane ≤ 2 min after claim, normal ≤ 10
      min), confirm exactly one `merged_pr` ledger row, claim `merged`, correct
      frozen points, audit row and a notification.
- [ ] Test a non-closing/wrong-author PR (must not award), a closed-but-not-
      merged PR, a reopened issue/revert (negative `revert` row once), and an
      abuse flag (user flagged, not auto-banned).
- [ ] Test all 5 accounts for the 5-active-claim cap, abandon/reactivate, and
      30-day expiry (or SQL-simulated clock on staging).
- [ ] Confirm banned user sessions cannot claim/submit and public pages hide
      banned/flagged profiles.
- [ ] Confirm maintainer submission path: submit repo, receive `curator_pending`
      email, auto-reject path, review in `/admin/submissions`, approve creates
      listed+approved repo and outbox row; verify idempotent repeats.

## Admin and account controls

- [ ] Sign in as an allow-listed admin from a clean browser profile (no
      cookies), confirm `/admin` works, non-admin GitHub user gets 403/gate, and
      `/admin` is noindex + disallowed in robots.
- [ ] Confirm `ADMIN_GITHUB_IDS` contains only owner/trusted accounts with 2FA;
      remove departed admins and verify access is revoked immediately.
- [ ] Export data from `/settings/account` (JSON attachment, no credentials);
      delete an account on staging and confirm tombstone, sessions cleared,
      ledger/claims preserved, `/privacy` behavior matches.
- [ ] Confirm `.env`/`.env.*.local` are untracked and no secrets are in git
      history (`gitleaks` clean).

## Public pages, SEO and accessibility

- [ ] Verify sitemap is reachable at `/sitemap/repos.xml` and `/sitemap/issues.xml` (advertised in `robots.txt`; `/sitemap.xml` is not a route), contains only public
      canonical URLs, and submit it in Google Search Console after custom domain
      is live; confirm no preview URLs are indexed.
- [ ] Check OG images render for home and at least 3 repo pages (Twitter/
      LinkedIn/Facebook validators or `curl` + image viewer), with absolute
      `og:image` URLs on the production domain.
- [ ] Run Lighthouse on `/`, `/repos`, a repo page and `/leaderboard` on mobile;
      record scores and fix regressions.
- [ ] Manual keyboard/a11y check on home, filters, leaderboard jump-to-me,
      notifications, admin queue and account settings; run axe/Playwright smoke
      (`pnpm --filter @osquest/web test:e2e` on a seeded local/staging DB).
- [ ] Check production security headers (`curl -I`): CSP nonce present, HSTS,
      `X-Content-Type-Options`, `Referrer-Policy`, `Permissions-Policy`,
      `X-Frame-Options`, and no CSP console errors.

## Deployment, database and security

- [ ] Production and staging projects created; environment matrix in
      `docs/ops/DEPLOY.md` filled in the secret stores (never git).
- [ ] Neon PITR enabled with retention matching `/privacy`; daily encrypted
      logical dumps scheduled; `BackupMissing` alert configured.
- [ ] Production roles created (`osquest_web_login`, `osquest_worker_login`,
      `osquest_migrator`); web uses pooled URL, worker/migrations use direct
      URL; least-privilege SQL checks pass on production.
- [ ] Hosted restore drill run on a fresh branch and recorded in
      `docs/ops/BACKUPS.md`; app boots against the restored database.
- [ ] `POST /api/revalidate` protected by secret and rate limit; worker
      revalidation works from staging/production; secret rotation procedure
      documented.
- [ ] Edge/WAF rate limits configured for public reads and `/api/auth/*`;
      spend alerts set at 50/80/100% on Vercel, Neon, Fly/Railway, Resend and AI.
- [ ] Load test run on staging per `docs/ops/LOADTEST.md` at 200 VUs; p95
      thresholds met or written plan recorded; top bottlenecks verified/fixed.
- [ ] Chaos drills executed on staging or local throwaway DB per
      `docs/ops/CHAOS.md`; outcomes recorded, no duplicate ledger rows.
      (Local DB-restart drill executed: exposed and fixed unhandled pg/pg-boss
      pool `57P01` crash; worker now survives and recovers `/healthz` in ~2.1 s.
      GitHub-down live drill and worker-SIGKILL-during-verify-claims drill
      remain staging actions; automated coverage exists.)

## Alerts and runbooks

- [ ] Every alert in `docs/ops/RUNBOOKS.md` created in the monitoring provider
      with the documented threshold.
- [ ] Trigger each alert once on staging (or via provider test) and confirm
      notification reaches on-call, including `WebDown`, `WorkerDown`,
      `WorkerSilent`, `QueueBacklog`, `JobFailures`, `DbConnectionsHigh`,
      `CostThreshold` (test notification), `BackupMissing`.
- [ ] On-call knows the break-glass DB procedure and rollback commands in
      `DEPLOY.md`/`RUNBOOKS.md`.
- [ ] Verify `/healthz` returns 200 and includes DB/queue status; uptime monitor
      checks `/` and `/healthz`.

## Email and external providers

- [ ] Resend domain verified (SPF/DKIM/DMARC), `EMAIL_FROM` and
      `CURATOR_EMAIL` set, bounce/complaint alerts configured.
- [ ] Test the full submission email path on staging:
      submitter → `check-submissions` → `curator_pending`/`auto_rejected` →
      `send-emails` → delivered; retry path leaves no duplicates.
- [ ] Test points-award and decoration-unlock emails; verify
      `users.email_notifications=false` suppresses email but not in-app
      notifications.
- [ ] GitHub OAuth app scopes limited to `read:user`; callback URLs restricted
      to production/staging/preview domains; client secret stored only in
      provider secrets.
- [ ] Optional AI: provider budget/key configured, `AI_RATING_ENABLED` matches
      worker config, staging dry run and budget exhaustion behavior checked.
- [ ] Optional Sentry: production DSNs set, a test error from web and worker
      appears scrubbed (no headers/cookies/bodies/emails/IPs).

## Launch day

- [ ] Final backup + restore check; record backup timestamp.
- [ ] Announcement/status channel ready; owner has rollback command and
      incident runbook at hand.
- [ ] Deploy worker then web via approved pipeline; run production smoke
      (`/`, `/repos`, repo page, `/leaderboard`, `/privacy`, `/terms`, login,
      account export).
- [ ] Watch alerts, `job_runs`, queue depth, DB connections/CPU, Resend
      delivery and Vercel error rate for 2 hours; no unresolved P1 incidents.
- [ ] Post-launch: schedule monthly restore drill, weekly Dependabot review and
      quarterly token rotation.
