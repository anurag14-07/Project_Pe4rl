 Schema lives in src/schema/*.ts (Drizzle). One file per domain: users, repos, issues, claims, ledger, submissions, decorations, system.
- Migrations: `pnpm db:generate` then review the SQL by hand before committing. Never edit applied migrations.
- Prefer database constraints over application checks: NOT NULL, CHECK, UNIQUE, FOREIGN KEY, partial unique indexes.
- GitHub IDs: bigint columns, mode "bigint" in Drizzle. Store the GraphQL node_id too where useful.
- Every table has created_at timestamptz default now(). Mutable tables also have updated_at maintained by trigger.
- point_events is append-only: no UPDATE or DELETE grants for the app role, enforced by a trigger that raises an exception.
- Every new query that serves a public page needs an index plan noted in the PR (EXPLAIN output for the main query).
- Export typed query helpers from src/queries/*, not raw tables, for anything used by more than one package.