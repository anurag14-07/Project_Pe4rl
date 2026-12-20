import { createWorkerLogger } from "./logging";
import { main } from "./main";

try {
  await main();
} catch (error) {
  // Startup can fail before the worker logger exists (for example when env
  // validation throws). Create a scrubbing logger here so the fatal line never
  // prints tokens, connection strings or PII, then exit non-zero.
  const logger = createWorkerLogger("info");
  logger.error({ err: error }, "worker exited after a fatal error");
  process.exit(1);
}
