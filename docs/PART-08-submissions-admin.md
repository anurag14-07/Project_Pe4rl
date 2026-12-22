# PART 08: Project submissions and admin review

Goal: a quality gate where maintainers or fans submit repos and the owner (a single curator) reviews recommendations quickly, with the database as the source of truth and in-app notifications for decisions.
Depends on: 02, 07. Blocks: nothing critical.

> Shipped behavior evolved beyond this original plan: see "Current implementation" below. Historical delivery steps were removed with the in-app-only direction.

## A. AGENTS.md block (save as `apps/web/src/server/submissions/AGENTS.md`)

- Submission requires login. Every submission and decision is a database row plus an audit_log entry; updates are in-app notifications only.
- Admin routes live under /admin and are protected server-side by a role check (users.role = admin or reviewer, bootstrapped from ADMIN_GITHUB_IDS).
- Approve and reject actions are POST-only with CSRF protection (same-origin JSON POST routes under `/api/admin/submissions`). Never put approve or reject links in notifications.
- Approving a submission creates or updates the repo row (status listed), enqueues sync-repo, and notifies the submitter. Rejecting requires a decision message.
- Hard checks (ownership mismatch, private/missing repo) auto-reject before a human sees them with a specific, helpful reason. Quality gates are advisory warnings for the curator.
- Never fetch GitHub from an admin page render. Run checks in worker jobs, never in the web request path.

## B. Agent prompt

````
ROLE
You are a senior full-stack engineer who builds clear review workflows. Read /AGENTS.md, apps/web/AGENTS.md and packages/db/AGENTS.md.

TASK
Implement submission and admin review.

SUBMISSION FLOW
1. /my-repo page (login required): fields project name, GitHub link, description ("why should we list this?", 50-1500 chars) and what you want from MUGEN (10-1000 chars).
   Instant GitHub-free URL validation (strict regex for https://github.com/{owner}/{name}) and ownership check against the signed-in login. Show clear error messages.
2. POST handler (zod): normalize and lowercase the URL; reject if the repo is already listed or already pending; limit 3 pending submissions per user and 10 per day per user.
3. Worker fetches repo facts once via packages/github (stars, license, last push, open issues, archived, fork, language, README excerpt) and re-checks ownership.
4. Hard checks auto-reject: ownership mismatch or private/missing repository. Quality gates (license present, not archived, not a fork, pushed within 12 months, at least 3 open issues, README present) are advisory warnings for the curator.
5. Accepted submissions wait for a curator in /admin/submissions. The submitter polls live status from Postgres only.
6. Submitter dashboard /my/submissions with status, decision message and reason; status also shown in /my-repo.

ADMIN SIDE
7. /admin/submissions ("Recommendations"): queue with filters (pending, approved, rejected), sort oldest first, and counts. /admin/submissions/[id]: details, GitHub link, stored facts, advisory gate warnings, the submitted info, an editable "curated summary" field and optional manual difficulty tweak for the first issues, a required decision message, then "Select & notify owner" or "Reject & notify owner".
8. On approve: transaction creates repo (listed), writes audit_log, enqueues sync-repo (high priority), sends the submitter an in-app notification. On reject: stores decision message and sends an in-app notification.
9. /admin/system: last job runs, failed jobs, claims flagged by abuse hooks, a button to ban or unban a user (audit logged). Keep it simple tables, no charts.
10. /admin/messages: broadcast to all active members or direct-message one GitHub username; writes idempotent in-app notifications and an audit row.
11. Optional reviewer role: admins can promote a user to reviewer. Reviewers can approve/reject but cannot ban or edit roles or send admin broadcasts.

NOTIFICATIONS
- In-app only (`user_notifications`). Unique dedupe keys ensure a retry never creates duplicates.

TESTING
- Unit: URL parsing, ownership, gate evaluation, duplicate detection (case and trailing slash variations).
- Integration: submit -> pending -> approve creates repo and enqueues job; reject stores decision message; unauthorized users cannot hit admin routes (403/redirect); double-click approve is idempotent.
- E2E: happy path against a seeded database.

ACCEPTANCE CRITERIA
- A non-admin cannot approve, view the queue, or call admin actions directly (tested).
- Every state change produces an audit_log row.
- Submitting the same repo twice in different URL spellings is blocked.
- The curator decides in under 60 seconds: the review page shows all facts without extra clicks.

PROCESS
Plan first (routes, role checks, notification events). Implement submit and checks before admin screens.
````

## Current implementation notes

The shipped code lives in `apps/web/src/app/my-repo`, `apps/web/src/app/api/submissions`, `apps/web/src/app/admin/submissions`, `apps/web/src/app/admin/messages`, `apps/web/src/components/SubmissionForm.tsx`, `packages/db/src/queries/submissions.ts`, `packages/db/src/queries/admin-messages.ts` and `apps/worker/src/jobs/check-submissions.ts`. Decisions require a message (5–2000 chars) stored on `submissions.decision_message` and delivered as an in-app `admin_message` notification.
