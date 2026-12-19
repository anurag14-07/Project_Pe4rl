import { PgBoss } from "pg-boss";
import type { Logger } from "pino";
import type { JobName } from "./payloads";
import type { JobRunner } from "./runner";
import { deadLetterQueueName, JOB_SCHEDULES, type JobScheduleEntry } from "./schedule";

/** pg-boss must use the DIRECT Neon endpoint; pooled (-pooler) hosts break polling/session assumptions. */
export function assertDirectDatabaseUrl(databaseUrl: string): void {
  let hostname: string;
  try {
    hostname = new URL(databaseUrl).hostname.toLowerCase();
  } catch {
    throw new Error("DATABASE_URL is not a valid postgres URL");
  }
  const firstLabel = hostname.split(".")[0] ?? "";
  if (firstLabel.endsWith("-pooler") || hostname.includes("-pooler.")) {
    throw new Error(
      'DATABASE_URL uses a pooled (-pooler) endpoint. pg-boss requires the DIRECT connection string (remove "-pooler" from the host).',
    );
  }
}

export interface BossIntervals {
  readonly pollIntervalSeconds: number;
  readonly maintenanceIntervalSeconds: number;
}

const DEFAULT_POLL_INTERVAL_SECONDS = 5;
const DEFAULT_MAINTENANCE_INTERVAL_SECONDS = 120;

export function createPgBoss(
  databaseUrl: string,
  intervals: BossIntervals,
  options: { readonly skipDirectCheck?: boolean } = {},
): PgBoss {
  if (options.skipDirectCheck !== true) {
    assertDirectDatabaseUrl(databaseUrl);
  }
  return new PgBoss({
    connectionString: databaseUrl,
    max: 5,
    application_name: "osquest-worker-boss",
    maintenanceIntervalSeconds: intervals.maintenanceIntervalSeconds,
    superviseIntervalSeconds: intervals.maintenanceIntervalSeconds,
    monitorIntervalSeconds: intervals.maintenanceIntervalSeconds,
    queueCacheIntervalSeconds: intervals.maintenanceIntervalSeconds,
    clockMonitorIntervalSeconds: 60,
  });
}

export function resolveBossIntervals(env: {
  readonly PGBOSS_POLL_INTERVAL_SECONDS?: number | undefined;
  readonly PGBOSS_MAINTENANCE_INTERVAL_SECONDS?: number | undefined;
}): BossIntervals {
  return {
    pollIntervalSeconds: env.PGBOSS_POLL_INTERVAL_SECONDS ?? DEFAULT_POLL_INTERVAL_SECONDS,
    maintenanceIntervalSeconds:
      env.PGBOSS_MAINTENANCE_INTERVAL_SECONDS ?? DEFAULT_MAINTENANCE_INTERVAL_SECONDS,
  };
}

export async function registerBoss(
  boss: PgBoss,
  runner: JobRunner,
  selected: readonly JobName[],
  intervals: BossIntervals,
  logger: Logger,
): Promise<void> {
  for (const name of selected) {
    await boss.createQueue(deadLetterQueueName(name)).catch(() => undefined);
  }
  for (const name of selected) {
    const config = JOB_SCHEDULES[name];
    await boss
      .createQueue(name, { ...config.queue, deadLetter: deadLetterQueueName(name) })
      .catch(() => undefined);
    await boss.work(
      name,
      {
        localConcurrency: config.localConcurrency,
        pollingIntervalSeconds: intervals.pollIntervalSeconds,
        batchSize: 1,
      },
      async (jobs) => {
        for (const job of jobs) {
          const data = (job.data ?? {}) as Record<string, unknown>;
          await runner.run(name, data, job.id);
        }
      },
    );
    const entries: readonly JobScheduleEntry[] =
      config.schedules ?? (config.cron !== undefined ? [{ cron: config.cron, data: {} }] : []);
    for (const entry of entries) {
      await boss.schedule(name, entry.cron, entry.data ?? {}, {
        tz: "UTC",
        ...(entry.key !== undefined ? { key: entry.key } : {}),
      });
    }
    logger.info(
      {
        job: name,
        crons: entries.map((entry) => entry.cron),
        cron: config.cron ?? null,
      },
      "queue registered",
    );
  }
}
