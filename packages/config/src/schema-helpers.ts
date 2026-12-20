import { z } from "zod";

export type EnvSource = Readonly<Record<string, string | undefined>>;

export const logLevels = ["fatal", "error", "warn", "info", "debug", "trace", "silent"] as const;

export const logLevelSchema = z
  .enum(logLevels, { error: `must be one of: ${logLevels.join(", ")}` })
  .default("info");

/**
 * Optional Sentry-compatible DSN (`https://<public-key>@<host>/<project-id>`).
 * The web app and worker parse it again with the pure helper in `@osquest/core`
 * before sending scrubbed error reports; malformed values fail startup.
 */
export const optionalSentryDsnSchema = z
  .string()
  .trim()
  .min(1)
  .max(2_048)
  .url()
  .refine((value) => value.startsWith("https://") || value.startsWith("http://"), {
    message: "must be an http(s) Sentry DSN URL",
  })
  .optional();

export function requiredString(label: string, minLength = 1) {
  const lengthMessage =
    minLength === 1 ? "must not be empty" : `must be at least ${minLength} characters`;
  return z.string({ error: `${label} is required` }).min(minLength, lengthMessage);
}

function hasProtocol(value: string, protocols: readonly string[]): boolean {
  try {
    const url = new URL(value);
    return protocols.includes(url.protocol) && url.hostname.length > 0;
  } catch {
    return false;
  }
}

export const databaseUrlSchema = z
  .string({ error: "DATABASE_URL is required" })
  .refine((value) => hasProtocol(value, ["postgres:", "postgresql:"]), {
    message: "must be a valid postgres:// or postgresql:// URL",
  });

export const siteUrlSchema = z
  .string({ error: "SITE_URL is required" })
  .refine((value) => hasProtocol(value, ["http:", "https:"]), {
    message: "must be a valid http(s) URL",
  })
  .transform((value) => value.replace(/\/+$/, ""));

export function commaSeparatedStringList(
  label: string,
  itemErrorMessage: string,
  itemPattern: RegExp,
) {
  return z
    .string({ error: `${label} is required` })
    .transform((raw) => [
      ...new Set(
        raw
          .split(",")
          .map((item) => item.trim())
          .filter((item) => item.length > 0),
      ),
    ])
    .refine((items) => items.length > 0, { message: "must contain at least one value" })
    .refine((items) => items.every((item) => itemPattern.test(item)), {
      message: itemErrorMessage,
    })
    .transform((items) => Object.freeze(items));
}

export function freezeEnv<T extends object>(env: T): Readonly<T> {
  for (const value of Object.values(env) as unknown[]) {
    if (Array.isArray(value)) {
      Object.freeze(value);
    }
  }
  return Object.freeze(env);
}
