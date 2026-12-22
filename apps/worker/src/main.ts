import { loadAiConfig } from "@osquest/config";
import { createDb, safeDatabaseErrorCode } from "@osquest/db";
import { createGitHubClient } from "@osquest/github";
import { createAiRuntime } from "./ai/runtime";
import { assertDirectDatabaseUrl, createPgBoss, registerBoss, resolveBossIntervals } from "./boss";
import { checkDatabase } from "./db-check";
import { enqueueDiscoveryNotifyJob, startDiscoveryNotifyListener } from "./discovery-notify";
import { createWorkerErrorReporter } from "./error-tracking";
import { DbETagStore } from "./etag-db";
import { RealGitHubAdapter } from "./github-port";
import { startHealthServer } from "./health";
import { createWorkerLogger } from "./logging";
import { createRuntime } from "./runtime";
import { selectedJobNames } from "./schedule";
import {
  enqueueCheckSubmissionsNotifyJob,
  startSubmissionNotifyListener,
} from "./submissions-notify";

function parseOnlyFlag(argv: readonly string[]): string[] | undefined {
  for (const arg of argv) {
    if (arg.startsWith("--only=")) {
      return arg
        .slice("--only=".length)
        .split(",")
        .map((item) => item.trim())
        .filter((item) => item.length > 0);
    }
  }
  return undefined;
}

export async function main(argv: readonly string[] = process.argv.slice(2)): Promise<void> {
  const { workerEnv } = await import("@osquest/config/worker");
  const logger = createWorkerLogger(workerEnv.LOG_LEVEL);
  const errorReporter = createWorkerErrorReporter({
    ...(workerEnv.SENTRY_DSN !== undefined ? { dsn: workerEnv.SENTRY_DSN } : {}),
    environment: workerEnv.NODE_ENV,
    logger,
  });

  assertDirectDatabaseUrl(workerEnv.DATABASE_URL);

  const database = await checkDatabase({ databaseUrl: workerEnv.DATABASE_URL });
  if (!database.ok) {
    logger.error(`database unreachable: ${database.reason}`);
    process.exit(1);
  }
  logger.info("database reachable");

  const only = parseOnlyFlag(argv) ?? workerEnv.WORKER_ONLY_JOBS;
  const selected = selectedJobNames(only);

  const handle = createDb(workerEnv.DATABASE_URL, {
    max: 10,
    onPoolError: (code) => logger.warn({ code }, "database pool client error"),
  });
  const github = new RealGitHubAdapter(
    createGitHubClient({
      tokens: workerEnv.GITHUB_TOKENS,
      etagStore: new DbETagStore(handle.pool),
    }),
  );
  const intervals = resolveBossIntervals(workerEnv);
  const boss = createPgBoss(workerEnv.DATABASE_URL, intervals);
  // pg-boss forwards pool errors (for example idle clients dropped during a
  // database restart/failover) as `error` events. Without a listener Node
  // terminates the process; log the safe code and let pg-boss reconnect.
  boss.on("error", (error) => {
    logger.warn({ code: safeDatabaseErrorCode(error) }, "pg-boss pool error");
  });
  const abort = new AbortController();
  const ai = createAiRuntime(loadAiConfig());

  const { runner } = createRuntime({
    pool: handle.pool,
    db: handle.db,
    github,
    logger,
    boss,
    signal: abort.signal,
    siteUrl: workerEnv.SITE_URL,
    revalidateSecret: workerEnv.REVALIDATE_SECRET,
    isDev: workerEnv.NODE_ENV !== "production",
    ai,
    errorReporter,
  });

  await boss.start();
  await registerBoss(boss, runner, selected, intervals, logger);

  const discoveryNotify = selected.includes("process-discovery-requests")
    ? startDiscoveryNotifyListener({
        databaseUrl: workerEnv.DATABASE_URL,
        logger,
        onQueued: async (requestId) => {
          const jobId = await enqueueDiscoveryNotifyJob(boss, requestId);
          logger.info({ requestId, jobId }, "discovery request notify handled");
        },
      })
    : null;

  const submissionNotify = selected.includes("check-submissions")
    ? startSubmissionNotifyListener({
        databaseUrl: workerEnv.DATABASE_URL,
        logger,
        onQueued: async (submissionId) => {
          const jobId = await enqueueCheckSubmissionsNotifyJob(boss, submissionId);
          logger.info({ submissionId, jobId }, "submission check notify handled");
        },
      })
    : null;

  const port = workerEnv.WORKER_PORT ?? 8081;
  const server = startHealthServer(handle.pool, selected, port);
  logger.info({ port, jobs: selected }, "worker ready");

  await new Promise<void>((resolve) => {
    let shuttingDown = false;
    const shutdown = (signal: NodeJS.Signals): void => {
      if (shuttingDown) return;
      shuttingDown = true;
      logger.info({ signal }, "shutting down");
      abort.abort();
      server.close();
      void (async () => {
        await Promise.all([
          discoveryNotify?.stop().catch(() => undefined),
          submissionNotify?.stop().catch(() => undefined),
        ]);
        await boss.stop({ graceful: true, timeout: 30_000 }).catch(() => undefined);
        await handle.close().catch(() => undefined);
        resolve();
      })();
    };
    process.once("SIGINT", () => shutdown("SIGINT"));
    process.once("SIGTERM", () => shutdown("SIGTERM"));
  });
}
