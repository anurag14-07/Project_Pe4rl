import pino from "pino";
import { checkDatabase } from "./db-check";
import { WORKER_READY_MESSAGE } from "./ready";

async function main(): Promise<void> {
  // Dynamic import so a bad environment is reported cleanly by the catch below
  // instead of as an unhandled module-evaluation stack trace.
  const { workerEnv } = await import("@osquest/config/worker");
  const logger = pino({ level: workerEnv.LOG_LEVEL });

  // One-shot startup probe. The result never carries the URL or credentials.
  const database = await checkDatabase({ databaseUrl: workerEnv.DATABASE_URL });
  if (!database.ok) {
    logger.error(`database unreachable: ${database.reason}`);
    process.exit(1);
  }
  logger.info("database reachable");

  logger.info(WORKER_READY_MESSAGE);

  // Long-running placeholder until the pg-boss consumer lands in Part 05.
  const keepAlive = setInterval(() => {}, 60_000);

  const shutdown = (signal: NodeJS.Signals): void => {
    logger.info({ signal }, "shutting down");
    clearInterval(keepAlive);
    process.exit(0);
  };

  process.once("SIGINT", () => shutdown("SIGINT"));
  process.once("SIGTERM", () => shutdown("SIGTERM"));
}

try {
  await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}
