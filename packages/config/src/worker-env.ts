import { loadWorkerEnv } from "./worker-schema";

/**
 * Frozen worker configuration, validated when `@osquest/config/worker` is imported.
 * Throws EnvValidationError naming every missing or malformed variable.
 */
export const workerEnv = loadWorkerEnv();
