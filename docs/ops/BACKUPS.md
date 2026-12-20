# Backups and restore

## Objectives

| Metric | Target | Mechanism |
| --- | --- | --- |
| RPO (max data loss) | ≤ 5 minutes | Neon continuous WAL / point-in-time recovery (PITR). |
| RTO (time to recover) | ≤ 60 minutes | Restore branch + migration check + app boot + smoke. |
| Retention | 7–14 days PITR; 30 days daily logical dumps; 90 days weekly | Neon retention + encrypted object storage. |
| Restore testing | Monthly (staging), before launch, after any DB incident | This document's drill. |

The database is the source of truth for claims, the append-only ledger,
submissions, email outbox, notifications and audit history. Losing it loses
user trust; there is no external replica of the ledger.

## What is backed up

- **Neon PITR**: continuous WAL for the production project/branch. Restores to
  a new branch at a timestamp; the original branch is untouched.
- **Daily logical dump**: `pg_dump --format=custom --no-owner --no-privileges`
  from the **direct** migrator URL to encrypted object storage
  (S3/R2/Backblaze) with lifecycle rules. Dumps contain PII; restrict access and
  encrypt at rest. Keep 30 daily + 12 weekly copies.
- **Roles/schema bootstrap SQL**: the role creation script from
  `docs/ops/DEPLOY.md` is stored in the password manager/secret store, not in
  the dump. A restore into a **new Neon project/cluster** needs the roles
  recreated before restoring ownership/ACLs.
- **Not backed up as files**: hosting env vars/secrets (stored in provider
  secret stores), GitHub tokens (rotate instead of restore), Sentry events.

Do not dump `pgboss` internals as business data; pg-boss recreates its schema
and schedules on worker start. Job history in `job_runs` is included in the
logical dump for audit.

## Neon PITR setup (owner)

1. Enable PITR/history retention on the production project (7–14 days,
   matching `/privacy`).
2. Set a `BackupMissing` alert if no backup/PITR checkpoint succeeds for 26 h.
3. Restrict Neon console access to the owner with 2FA; use separate projects or
   branches for staging/preview.
4. Record the retention window in the privacy page and this document when it
   changes.

## Daily logical dump (owner/CI)

Run from a secure environment (not Vercel) with the migrator direct URL:

```bash
pg_dump "$MIGRATION_DATABASE_URL" \
  --format=custom --no-owner --no-privileges --no-comments \
  --file="osquest-$(date -u +%Y%m%dT%H%M%SZ).dump"
# Encrypt and upload with the object-store CLI, then verify the object size.
```

Never print the URL. Do not commit dumps. A dump is a point-in-time snapshot;
PITR is the primary recovery mechanism for the last few minutes.

## Restore drill (run monthly and before launch)

Use a **fresh branch/project**, never production. The goal is to prove the dump
or PITR snapshot boots the real app.

1. Create a fresh Neon branch/project from the backup timestamp (PITR) or a
   fresh empty database for the logical dump.
2. If restoring a logical dump into a new cluster, create the group/login roles
   first (`docs/ops/DEPLOY.md`) so ownership/ACL statements apply.
3. Restore:
   - PITR: Neon creates the branch already restored; no command needed.
   - Logical dump: `pg_restore --dbname "$RESTORE_DATABASE_URL" --no-owner
     --no-privileges osquest-<timestamp>.dump` (or omit `--no-owner` when the
     roles exist and you want to preserve ownership).
4. Verify schema/migration state:
   - `SELECT count(*) FROM drizzle.__drizzle_migrations;` matches the expected
     migration count.
   - `pnpm db:migrate` with the restore URL is a no-op (no pending migrations).
5. Verify business invariants with read-only SQL:
   - `point_events` row count and sum of points;
   - `claims` status counts;
   - `repos` approved+listed count;
   - newest `job_runs.finished_at`;
   - `SELECT count(*) FROM pg_roles WHERE rolname IN ('osquest_web',
     'osquest_worker');`
6. Boot the app against the restore URL:
   - Web: set `DATABASE_URL` to the restored pooled URL and run
     `pnpm --filter @osquest/web build && pnpm --filter @osquest/web start`
     (or deploy a temporary Vercel preview).
   - Worker: set `DATABASE_URL` to the restored **direct** URL and start the
     worker; confirm `database reachable` and `/healthz` `{ ok: true }`.
7. Smoke `/`, `/repos`, `/leaderboard`, `/privacy`, `/terms`, a repo page, and a
   signed-in claim page. Do not run write jobs against the restored branch
   unless testing idempotency.
8. Record date, backup timestamp, restore duration, row counts, migration count,
   app version and any errors in the evidence table below.
9. Destroy the restore branch/project after recording evidence (PII).

## Local restore drill evidence

Executed 2026-12-20 against the local Docker Postgres 16 cluster
(`osquest-postgres`), using a fresh source database migrated and seeded from the
repository, a custom-format `pg_dump`, and a fresh destination database. The
drill ran end-to-end and uncovered two worker resilience bugs on database
restart, fixed in the same change (see below and `docs/ops/CHAOS.md`).

| Step | Result |
| --- | --- |
| Source DB migrated + seeded | `pnpm db:migrate` (11 migrations) and `pnpm db:seed` succeeded; seed = 20 users, 15 repos, 200 issues, 61 claims, 45 point events, 6 submissions, 15 decorations. |
| Dump | `pg_dump -Fc` produced a 124,493-byte custom dump inside the container; dump file removed after verification. |
| Restore into fresh DB | First restore with `--no-owner` succeeded but left matviews/`pgboss` owned by the restoring superuser instead of `osquest_worker`; re-did the destination restore **without** `--no-owner` (roles already exist from source migrations). `--exit-on-error` exited 0. |
| Row counts after restore | Matched source exactly: users 20, repos 15, issues 200, claims 61, point_events 45, submissions 6, decorations 15, `drizzle.__drizzle_migrations` 11. |
| Ownership/privileges after restore | `leaderboard_language`/`leaderboard_monthly`/`leaderboard_all_time` and schema `pgboss` owned by `osquest_worker`; `osquest_web` has `SELECT` but no `INSERT` on `point_events`; `osquest_worker` has `INSERT` but no `UPDATE`/`DELETE`. |
| Migrations after restore | `pnpm db:migrate` against the destination exited 0 with no pending migrations. |
| Web boot | `pnpm --filter @osquest/web build` succeeded against the restored DB; `next start -p 3100` returned 200 for `/`, `/repos`, `/repos/seed-org-1/seed-repo-01`, `/issues`, `/leaderboard`, `/privacy`, `/terms`, `/robots.txt`, `/login`, `/settings/account`; `/sitemap/repos.xml` and `/sitemap/issues.xml` returned 200 (`application/xml`). CSP/security headers present; restored seed catalog and "Deleted user" privacy text rendered. `/sitemap.xml` is not a route (split sitemaps are advertised in `robots.txt`). |
| Worker boot | Worker started with `--only=revalidate-web` against the restored direct DB URL: logged `database reachable`, `queue registered`, `worker ready`; `/healthz` returned `{"ok":true,"db":"ok",...}`. |
| Cleanup | Both drill databases dropped, dump removed from container; `osquest_dev`/`osquest_test` untouched. |

**Deviations / fixes found:** restoring with `--no-owner` does not preserve
role ownership, and migration 0010 will not re-run because drizzle records it as
applied; when restoring into a cluster that already has the roles, omit
`--no-owner` (or manually re-apply ownership/grants). A separate local chaos
drill (`docs/ops/CHAOS.md`, DB restart during worker idle) initially crashed
the worker because the pg Pool and pg-boss Pools emitted unhandled `error`
events on `57P01`; `createDb` now always attaches a pool error listener and
passes only whitelisted codes to the logger, and `main` attaches `boss.on("error")`.
After the fix the worker survived a Postgres container restart.

Hosted Neon PITR restore and the 100-repo/production-like dataset remain owner
actions and must be recorded separately before launch.

## Drill log

<!-- Append one entry per drill. Never include connection strings or secrets. -->

| Date | Environment | Backup type | Restore target | Duration | Result / notes |
| --- | --- | --- | --- | --- | --- |
| 2026-12-20 | Local Docker Postgres 16 | `pg_dump -Fc` from seeded `osquest_restore_drill_src` (124,493 bytes) | Fresh `osquest_restore_drill_dst` | < 2 min total | Passed: counts/migrations/ownership matched; web + worker booted against restore; drill DBs dropped. Local only; hosted PITR drill still open. |

### 2026-12-20 local drill details

Commands used (local placeholder credentials only; never used in production):

```bash
docker exec osquest-postgres psql -U osquest -d postgres \
  -c "CREATE DATABASE osquest_restore_drill_src" \
  -c "CREATE DATABASE osquest_restore_drill_dst"
DATABASE_URL=postgresql://osquest:osquest@localhost:5432/osquest_restore_drill_src pnpm db:migrate
DATABASE_URL=postgresql://osquest:osquest@localhost:5432/osquest_restore_drill_src pnpm db:seed
docker exec osquest-postgres pg_dump -U osquest -d osquest_restore_drill_src -Fc -f /tmp/osquest-restore-drill.dump
# --no-owner lost matview/pgboss ownership; recreated destination and restored preserving ownership:
docker exec osquest-postgres pg_restore -U osquest -d osquest_restore_drill_dst --exit-on-error /tmp/osquest-restore-drill.dump
DATABASE_URL=postgresql://osquest:osquest@localhost:5432/osquest_restore_drill_dst pnpm db:migrate   # no-op
# Started Next production server and worker against destination; checked pages/headers/healthz.
docker exec osquest-postgres psql -U osquest -d postgres \
  -c "DROP DATABASE osquest_restore_drill_src" -c "DROP DATABASE osquest_restore_drill_dst"
# Removed /tmp/osquest-restore-drill.dump inside the container.
```

## Restore safety rules

- Never restore over the production database in place. Restore to a new branch,
  verify, then promote/cut over by changing `DATABASE_URL` in the secret store.
- Never run the app as the database owner. For a logical restore into a cluster
  where the `osquest_web`/`osquest_worker` roles already exist, restore without
  `--no-owner` so matview/`pgboss` ownership is preserved; if ownership or ACLs
  were not preserved, re-apply the grants/ownership from migration 0010
  manually (`db:migrate` will not re-run an applied migration).
- A restore can reintroduce data deleted after the backup timestamp (including
  tombstoned users). After a restore, re-apply account deletions from the
  `audit_log`/tombstone records if needed, and document the PII exposure.
- Keep dumps encrypted and access-controlled; delete them on the documented
  lifecycle. A dump is PII.
- Test the restore path after changing providers, roles or migration tooling.
