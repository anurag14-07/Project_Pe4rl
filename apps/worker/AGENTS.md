Entry point src/main.ts boots pg-boss, registers handlers from src/jobs/*, registers schedules, starts a tiny health HTTP server.
- One file per job in src/jobs. A handler is: parse payload (zod) -> do work in small transactions -> return stats. No business rules here; call packages/core.
- Idempotency is mandatory: upserts with ON CONFLICT, singletonKey on jobs that must not overlap, and safe re-runs after partial failure.
- Jobs must be cancellable and respect a global shutdown signal. On SIGTERM finish the current job, then exit.
- Every job writes a job_runs row (start, end, status, stats). Errors include the job name and payload id, never secrets.
- Never let one bad repo fail a batch. Catch per item, record, continue.
- Concurrency and cron times come from src/schedule.ts so they are all visible in one place.
