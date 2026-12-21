import { z } from "zod";
import { EnvValidationError } from "./env-error";
import { githubTokensSchema } from "./github-tokens";
import { loadRootEnvFile } from "./load-env";
import {
  databaseUrlSchema,
  type EnvSource,
  freezeEnv,
  logLevelSchema,
  optionalSentryDsnSchema,
  requiredString,
  siteUrlSchema,
} from "./schema-helpers";

/**
 * Variables available to apps/worker. Auth and admin allow-list secrets are
 * deliberately absent.
 */
const optionalPortSchema = z
  .string()
  .regex(/^\d+$/, { message: "must be a port number" })
  .transform((value) => Number.parseInt(value, 10))
  .refine((value) => value >= 1 && value <= 65535, { message: "must be a port number" })
  .optional();

const optionalPositiveSecondsSchema = z
  .string()
  .regex(/^\d+$/, { message: "must be a positive whole number of seconds" })
  .transform((value) => Number.parseInt(value, 10))
  .refine((value) => value >= 1, { message: "must be at least 1 second" })
  .optional();

export const workerEnvSchema = z.object({
  DATABASE_URL: databaseUrlSchema,
  GITHUB_TOKENS: githubTokensSchema,
  REVALIDATE_SECRET: requiredString("REVALIDATE_SECRET", 32),
  SITE_URL: siteUrlSchema,
  LOG_LEVEL: logLevelSchema,
  /** Optional Sentry-compatible DSN for scrubbed worker error reports. */
  SENTRY_DSN: optionalSentryDsnSchema,
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  WORKER_PORT: optionalPortSchema,
  WORKER_ONLY_JOBS: z
    .string()
    .transform((raw) => [
      ...new Set(
        raw
          .split(",")
          .map((item) => item.trim())
          .filter((item) => item.length > 0),
      ),
    ])
    .optional(),
  PGBOSS_POLL_INTERVAL_SECONDS: optionalPositiveSecondsSchema,
  PGBOSS_MAINTENANCE_INTERVAL_SECONDS: optionalPositiveSecondsSchema,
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
