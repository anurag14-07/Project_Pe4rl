# Decisions

Record architecture decisions and assumptions here as they are made. Add a new row for each
decision; do not rewrite existing rows.

| Date | Decision | Reason | Consequence |
| --- | --- | --- | --- |
| 2026-12-16 | Development can use a hosted Neon Postgres in the Singapore region instead of Docker. `scripts/dev.mjs` skips `docker compose` when `DATABASE_URL` is not a loopback host (`localhost`, `127.0.0.1`, `::1`); the worker runs a one-shot `select 1` check at startup with `pg` (5s connect and query timeouts) and logs `database reachable` or a code-based error, never the URL. `pg` is added as the worker's only database dependency; no ORM yet. | Docker is not available on the development machine; the local Docker path stays for anyone who has it. | `pnpm dev` needs network access and a valid `.env` when hosted. TLS verification stays on (the hosted URL's `sslmode=require` means full verification; `rejectUnauthorized: false` is not used). The worker exits non-zero if the database is unreachable. Tests must use a separate database, never the development one. Parts 02/05 will reuse `pg` rather than add another driver. |
