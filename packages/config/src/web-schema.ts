import { z } from "zod";
import { EnvValidationError } from "./env-error";
import { loadRootEnvFile } from "./load-env";
import {
  commaSeparatedStringList,
  databaseUrlSchema,
  type EnvSource,
  freezeEnv,
  logLevelSchema,
  optionalSentryDsnSchema,
  requiredString,
  siteUrlSchema,
} from "./schema-helpers";

/**
 * Variables available to apps/web. GITHUB_TOKENS is deliberately absent:
 * visitor-facing web code must never talk to GitHub.
 */
export const webEnvSchema = z.object({
  DATABASE_URL: databaseUrlSchema,
  AUTH_SECRET: requiredString("AUTH_SECRET", 32),
  AUTH_GITHUB_ID: requiredString("AUTH_GITHUB_ID"),
  AUTH_GITHUB_SECRET: requiredString("AUTH_GITHUB_SECRET"),
  RESEND_API_KEY: requiredString("RESEND_API_KEY"),
  ADMIN_GITHUB_IDS: commaSeparatedStringList(
    "ADMIN_GITHUB_IDS",
    "must be a comma-separated list of numeric GitHub user IDs",
    /^\d+$/,
  ),
  REVALIDATE_SECRET: requiredString("REVALIDATE_SECRET", 32),
  SITE_URL: siteUrlSchema,
  LOG_LEVEL: logLevelSchema,
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  /** Optional Sentry-compatible DSN for scrubbed server error reports. */
  SENTRY_DSN: optionalSentryDsnSchema,
  AI_RATING_ENABLED: z
    .enum(["true", "false"], { error: "AI_RATING_ENABLED must be true or false" })
    .default("false")
    .transform((value) => value === "true"),
});

export type WebEnv = Readonly<z.output<typeof webEnvSchema>>;

export function parseWebEnv(source: EnvSource): WebEnv {
  const result = webEnvSchema.safeParse(source);
  if (!result.success) {
    throw new EnvValidationError("web", result.error);
  }
  return freezeEnv(result.data);
}

/**
 * Validates web configuration. With no argument, `<repo root>/.env` is loaded
 * first (existing process.env values win), then process.env is validated.
 */
export function loadWebEnv(source?: EnvSource): WebEnv {
  if (source === undefined) {
    loadRootEnvFile();
    return parseWebEnv(process.env);
  }
  return parseWebEnv(source);
}
