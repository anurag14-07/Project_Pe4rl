# Submissions and curator review rules (Part 08)

- Submission requires login. The email is a notification, never the source of truth. Every submission and decision is a database row plus an audit_log entry.
- Admin routes live under /admin and are protected server-side by a role check (users.role = admin or reviewer, bootstrapped from ADMIN_GITHUB_IDS).
- Approve and reject actions are POST-only with CSRF protection (same-origin JSON POST routes under `/api/admin/submissions`). Never put approve or reject links in emails.
- Approving a submission creates or updates the repo row (status listed), enqueues sync-repo, and notifies the submitter. Rejecting requires a reason (one line minimum).
- Auto-reject runs before a human sees it, with a specific, helpful reason ("no license file", "no push in 12 months").
- Never fetch GitHub from an admin page render. Run checks in the submit handler (once) or worker jobs.

## Implementation notes

- Web request handlers never call GitHub (`@osquest/github` is forbidden in `apps/web`).
  `POST /api/submissions` validates the strict `https://github.com/{owner}/{name}` URL
  and pitch with zod, checks duplicates and limits in Postgres, and inserts a
  `pending` submission with `check_state = 'queued'`. It returns immediately.
- The worker's `check-submissions` job claims queued checks, fetches repository
  facts and README once with the worker's GitHub tokens, stores the snapshot and
  gate results, auto-rejects failing submissions with a specific reason (queuing
  the submitter email), or marks passing submissions `checked` (queuing the
  curator email). Approval is refused by the database helper until `checked`.
- All notification email rows live in `email_deliveries` with a unique
  `submission:<id>:<event>` key; the worker's `send-emails` job sends them through
  Resend with `Idempotency-Key` equal to that key and exponential retries.
- Reviewer authorization is resolved fresh from Postgres on every request:
  unauthenticated → sign-in gate; banned or neither an allow-listed admin nor a
  stored reviewer → forbidden. The queue, detail and action APIs use this check.
  `/admin` repository review and `/admin/system` (ban/unban/role changes) remain
  strict allow-listed admins only.
- Approvals and rejections are idempotent (`kind: "already"`) and each real
  transition writes `audit_log` rows and an email outbox row in one transaction.
- Manual difficulty hints chosen at approval are stored in
  `repos.discovery_evidence` and applied by the worker's `sync-issues` job to the
  lowest-numbered issues as `rating_source = 'manual'`.
