import { z } from "zod";
import { EnvValidationError } from "./env-error";
import { loadRootEnvFile } from "./load-env";
import {
  commaSeparatedStringList,
  databaseUrlSchema,
  type EnvSource,
  freezeEnv,
  logLevelSchema,
  requiredString,
  siteUrlSchema,
} from "./schema-helpers";

/**
 * Variables available to apps/worker. Auth, admin and email secrets are
 * deliberately absent: the worker does not need them.
 */
export const workerEnvSchema = z.object({
  DATABASE_URL: databaseUrlSchema,
  GITHUB_TOKENS: commaSeparatedStringList(
    "GITHUB_TOKENS",
    "must be a comma-separated list of GitHub tokens without whitespace",
    /^\S+$/,
  ),
  REVALIDATE_SECRET: requiredString("REVALIDATE_SECRET", 32),
  SITE_URL: siteUrlSchema,
  LOG_LEVEL: logLevelSchema,
});

export type WorkerEnv = Readonly<z.output<typeof workerEnvSchema>>;

export function parseWorkerEnv(source: EnvSource): WorkerEnv {
  const result = workerEnvSchema.safeParse(source);
  if (!result.success) {
    throw new EnvValidationError("worker", result.error);
  }
  return freezeEnv(result.data);
}

/**
 * Validates worker configuration. With no argument, `<repo root>/.env` is loaded
 * first (existing process.env values win), then process.env is validated.
 */
export function loadWorkerEnv(source?: EnvSource): WorkerEnv {
  if (source === undefined) {
    loadRootEnvFile();
    return parseWorkerEnv(process.env);
  }
  return parseWorkerEnv(source);
}
