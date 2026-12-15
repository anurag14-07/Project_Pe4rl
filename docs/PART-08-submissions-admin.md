# PART 08: Project submissions and admin review

Goal: a quality gate where maintainers or fans submit repos and you (the single curator) approve or reject them quickly, with the database as the source of truth and email only as a notification.
Depends on: 02, 07. Blocks: nothing critical.

## A. AGENTS.md block (save as `apps/web/src/server/submissions/AGENTS.md`)

- Submission requires login. The email is a notification, never the source of truth. Every submission and decision is a database row plus an audit_log entry.
- Admin routes live under /admin and are protected server-side by a role check (users.role = admin or reviewer, bootstrapped from ADMIN_GITHUB_IDS).
- Approve and reject actions are POST-only server actions with CSRF protection. Never put approve or reject links in emails.
- Approving a submission creates or updates the repo row (status listed), enqueues sync-repo, and notifies the submitter. Rejecting requires a reason (one line minimum).
- Auto-reject runs before a human sees it, with a specific, helpful reason ("no license file", "no push in 12 months").
- Never fetch GitHub from an admin page render. Run checks in the submit handler (once) or worker jobs.

## B. Agent prompt

````
ROLE
You are a senior full-stack engineer who builds clear review workflows. Read /AGENTS.md, apps/web/AGENTS.md and packages/db/AGENTS.md.

TASK
Implement submission and admin review.

SUBMISSION FLOW
1. /submit page (login required): fields repo URL and pitch ("why should we list this?", 50-1500 chars) plus an optional "I am a maintainer" checkbox.
   Live URL validation (strict regex for https://github.com/{owner}/{name}). Show clear error messages.
2. POST handler (zod): normalize and lowercase the URL; reject if the repo is already listed or already pending; limit 3 pending submissions per user and 10 per day per user.
3. Fetch repo facts once via packages/github (stars, license, last push, open issues, archived, fork, language, README excerpt). Compute `submitter_is_owner` using the
   submitter's own permissions only if the user's token is available in the session at that moment; otherwise mark it unknown. Do not persist the token.
4. Auto-gates (data in packages/core constants): license present, not archived, not a fork, pushed within 12 months, at least 3 open issues, README present.
   If any gate fails, set status auto_rejected with a specific message and show it to the submitter immediately. No email to you.
5. Otherwise insert status pending and email the curator via Resend with: repo link, key facts, the pitch, submitter login, whether the submitter is the owner,
   and a link to /admin/submissions/{id} (login required, role checked).
6. Submitter dashboard /my/submissions with status and reason.

ADMIN SIDE
7. /admin/submissions: queue with filters (pending, approved, rejected), sort oldest first, and counts. /admin/submissions/[id]: details, GitHub link, stored facts,
   the pitch, an editable "curated summary" field and optional manual difficulty tweak for the first issues, then Approve or Reject (with required reason).
8. On approve: transaction creates repo (listed), writes audit_log, enqueues sync-repo (high priority), sends the submitter an email. On reject: stores reason, emails submitter.
9. /admin/system: last job runs, failed jobs, claims flagged by abuse hooks, a button to ban or unban a user (audit logged). Keep it simple tables, no charts.
10. Optional reviewer role: admins can promote a user to reviewer. Reviewers can approve/reject but cannot ban or edit roles.

EMAIL
- React Email or plain HTML templates, tested with snapshot tests. Retries with idempotency key (submission id + event) so a retry never sends duplicates.

TESTING
- Unit: URL parsing, gate evaluation, duplicate detection (case and trailing slash variations).
- Integration: submit -> pending -> approve creates repo and enqueues job; reject stores reason; unauthorized users cannot hit admin routes (403/redirect); double-click approve is idempotent.
- E2E: happy path with the email provider mocked.

ACCEPTANCE CRITERIA
- A non-admin cannot approve, view the queue, or call admin actions directly (tested).
- Every state change produces an audit_log row.
- Submitting the same repo twice in different URL spellings is blocked.
- The curator decides in under 60 seconds: the review page shows all facts without extra clicks.

PROCESS
Plan first (routes, role checks, email events). Implement submit and gates before admin screens.
````
