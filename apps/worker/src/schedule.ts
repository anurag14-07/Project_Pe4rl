import type { QueueOptions } from "pg-boss";
import { JOB_NAMES, type JobName } from "./payloads";

/** All cron times, concurrency and retry policy live here (see AGENTS.md). */
export interface JobScheduleEntry {
  readonly cron: string;
  /** Distinct pg-boss schedule key when a queue has more than one cron. */
  readonly key?: string;
  /** Scheduled job payload; defaults to `{}`. */
  readonly data?: Record<string, unknown>;
}

export interface JobScheduleConfig {
  readonly cron?: string;
  /** Multiple cron entries on the same queue (each needs its own `key`). */
  readonly schedules?: readonly JobScheduleEntry[];
  readonly localConcurrency: number;
  readonly queue: Pick<
    QueueOptions,
    | "expireInSeconds"
    | "retryLimit"
    | "retryDelay"
    | "retryBackoff"
    | "retryDelayMax"
    | "deleteAfterSeconds"
  >;
}

const BASE_QUEUE: JobScheduleConfig["queue"] = {
  expireInSeconds: 900,
  retryLimit: 3,
  retryDelay: 30,
  retryBackoff: true,
  retryDelayMax: 1800,
  deleteAfterSeconds: 7 * 24 * 3600,
};

export const JOB_SCHEDULES: Readonly<Record<JobName, JobScheduleConfig>> = Object.freeze({
  "discover-repos": { cron: "0 3 * * 1", localConcurrency: 1, queue: BASE_QUEUE },
  // Admin-triggered discovery requests from the web UI; picks up queued rows
  // every minute and searches GitHub with the same queries/quality gates.
  "process-discovery-requests": {
    cron: "* * * * *",
    localConcurrency: 1,
    queue: { ...BASE_QUEUE, expireInSeconds: 1800, retryDelay: 10 },
  },
  "sync-repo": {
    localConcurrency: 5,
    queue: { ...BASE_QUEUE, expireInSeconds: 1800 },
  },
  "sync-issues": {
    localConcurrency: 5,
    queue: { ...BASE_QUEUE, expireInSeconds: 1800 },
  },
  "schedule-sync": { cron: "*/10 * * * *", localConcurrency: 1, queue: BASE_QUEUE },
  "snapshot-stars": { cron: "10 0 * * *", localConcurrency: 1, queue: BASE_QUEUE },
  "recompute-trending": { cron: "*/30 * * * *", localConcurrency: 1, queue: BASE_QUEUE },
  "refresh-leaderboards": { cron: "*/5 * * * *", localConcurrency: 1, queue: BASE_QUEUE },
  "revalidate-web": {
    localConcurrency: 2,
    queue: { ...BASE_QUEUE, retryLimit: 2, retryDelay: 10 },
  },
  // Operator-triggered only (pnpm worker:rerate or worker:run-job); no cron.
  "rerate-issues": {
    localConcurrency: 1,
    queue: { ...BASE_QUEUE, expireInSeconds: 3600 },
  },
  // Enqueued by sync-issues per approved+listed repo and runnable via pnpm worker:rate-ai; no cron.
  "rate-ai": {
    localConcurrency: 1,
    queue: { ...BASE_QUEUE, expireInSeconds: 3600 },
  },
  // Part 07: 10-minute verification for all active claims plus a 2-minute fast
  // lane for claims created in the last 24 hours. Two schedules share the queue.
  "verify-claims": {
    schedules: [
      { cron: "*/10 * * * *", key: "normal", data: {} },
      { cron: "*/2 * * * *", key: "fast-lane", data: { fastLane: true } },
    ],
    localConcurrency: 1,
    queue: { ...BASE_QUEUE, expireInSeconds: 1800 },
  },
  "detect-reversals": {
    cron: "0 4 * * *",
    localConcurrency: 1,
    queue: { ...BASE_QUEUE, expireInSeconds: 3600 },
  },
  "expire-claims": {
    cron: "0 * * * *",
    localConcurrency: 1,
    queue: BASE_QUEUE,
  },
  // Part 08: poll queued submission fact checks and drain the email outbox.
  "check-submissions": {
    cron: "* * * * *",
    localConcurrency: 1,
    queue: { ...BASE_QUEUE, expireInSeconds: 300, retryDelay: 10 },
  },
  "send-emails": {
    cron: "* * * * *",
    localConcurrency: 1,
    queue: { ...BASE_QUEUE, expireInSeconds: 300, retryDelay: 10 },
  },
  // Part 09: nightly deterministic decoration sweep; per-user runs are enqueued
  // by verify-claims after awards.
  "evaluate-decorations": {
    cron: "15 4 * * *",
    localConcurrency: 1,
    queue: { ...BASE_QUEUE, expireInSeconds: 1800 },
  },
});

export function deadLetterQueueName(name: JobName): string {
  return `${name}-dead-letter`;
}

/** Adaptive sync intervals, in minutes. Approved+listed repos only; see jobs/schedule-sync.ts. */
export const HOT_SYNC_INTERVAL_MINUTES = 45;
export const QUIET_SYNC_INTERVAL_MINUTES = 24 * 60;
export const HOT_TRENDING_THRESHOLD = 1;
export const HOT_RECENT_ACTIVITY_DAYS = 7;
export const SCHEDULE_SYNC_DEFAULT_BATCH = 100;
/** schedule-sync enqueues nothing while core remaining is below this fraction of the limit. */
export const QUOTA_GUARD_FRACTION = 0.2;

export function selectedJobNames(only?: readonly string[]): JobName[] {
  if (only === undefined || only.length === 0) {
    return [...JOB_NAMES];
  }
  const invalid = only.filter((name) => !(JOB_NAMES as readonly string[]).includes(name));
  if (invalid.length > 0) {
    throw new Error(`Unknown job name(s): ${invalid.join(", ")}`);
  }
  return JOB_NAMES.filter((name) => only.includes(name));
}
