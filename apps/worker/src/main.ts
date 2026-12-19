import { loadAiConfig } from "@osquest/config";
import { createDb } from "@osquest/db";
import { createGitHubClient } from "@osquest/github";
import pino from "pino";
import { createAiRuntime } from "./ai/runtime";
import { assertDirectDatabaseUrl, createPgBoss, registerBoss, resolveBossIntervals } from "./boss";
import { checkDatabase } from "./db-check";
import { DbETagStore } from "./etag-db";
import { RealGitHubAdapter } from "./github-port";
import { startHealthServer } from "./health";
import { createRuntime } from "./runtime";
import { selectedJobNames } from "./schedule";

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
  const logger = pino({
    level: workerEnv.LOG_LEVEL,
    redact: ["req.headers.authorization", "headers.authorization"],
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

  const handle = createDb(workerEnv.DATABASE_URL, { max: 10 });
  const github = new RealGitHubAdapter(
    createGitHubClient({
      tokens: workerEnv.GITHUB_TOKENS,
      etagStore: new DbETagStore(handle.pool),
    }),
  );
  const intervals = resolveBossIntervals(workerEnv);
  const boss = createPgBoss(workerEnv.DATABASE_URL, intervals);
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
    email: {
      resendApiKey: workerEnv.RESEND_API_KEY ?? null,
      from: workerEnv.EMAIL_FROM,
      curatorEmail: workerEnv.CURATOR_EMAIL ?? null,
    },
  });

  await boss.start();
  await registerBoss(boss, runner, selected, intervals, logger);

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
        await boss.stop({ graceful: true, timeout: 30_000 }).catch(() => undefined);
        await handle.close().catch(() => undefined);
        resolve();
      })();
    };
    process.once("SIGINT", () => shutdown("SIGINT"));
    process.once("SIGTERM", () => shutdown("SIGTERM"));
  });
}
