import { z } from "zod";
import { EnvValidationError } from "./env-error";
import { loadRootEnvFile } from "./load-env";
import { type EnvSource, freezeEnv } from "./schema-helpers";

/** Default daily cap on AI rating calls; every attempt (including retries) counts. */
export const DEFAULT_AI_DAILY_CALL_BUDGET = 500;

const optionalTrimmed = z
  .string()
  .optional()
  .transform((value) => {
    const trimmed = value?.trim();
    return trimmed === undefined || trimmed.length === 0 ? undefined : trimmed;
  });

const httpUrlSchema = z
  .string()
  .transform((value) => value.replace(/\/+$/, ""))
  .refine(
    (value) => {
      try {
        const url = new URL(value);
        return (url.protocol === "http:" || url.protocol === "https:") && url.hostname.length > 0;
      } catch {
        return false;
      }
    },
    { message: "AI_BASE_URL must be a valid http(s) URL" },
  );

const optionalDailyBudgetSchema = z
  .string()
  .optional()
  .transform((value, ctx) => {
    if (value === undefined || value.trim().length === 0) {
      return undefined;
    }
    if (!/^\d+$/.test(value.trim())) {
      ctx.addIssue({
        code: "custom",
        message: "AI_DAILY_CALL_BUDGET must be a positive whole number",
      });
      return z.NEVER;
    }
    const parsed = Number.parseInt(value.trim(), 10);
    if (parsed < 1) {
      ctx.addIssue({
        code: "custom",
        message: "AI_DAILY_CALL_BUDGET must be at least 1",
      });
      return z.NEVER;
    }
    return parsed;
  });

const aiConfigSchema = z
  .object({
    AI_BASE_URL: optionalTrimmed,
    AI_MODEL: optionalTrimmed,
    AI_API_KEY: optionalTrimmed,
    AI_DAILY_CALL_BUDGET: optionalDailyBudgetSchema,
  })
  .superRefine((value, ctx) => {
    const provided = [value.AI_BASE_URL, value.AI_MODEL, value.AI_API_KEY];
    const anyProvided = provided.some((item) => item !== undefined);
    const allProvided = provided.every((item) => item !== undefined);
    if (anyProvided && !allProvided) {
      for (const key of ["AI_BASE_URL", "AI_MODEL", "AI_API_KEY"] as const) {
        if (value[key] === undefined) {
          ctx.addIssue({
            code: "custom",
            path: [key],
            message: `${key} is required when any AI_* variable is set`,
          });
        }
      }
    }
    if (value.AI_BASE_URL !== undefined) {
      const url = httpUrlSchema.safeParse(value.AI_BASE_URL);
      if (!url.success) {
        ctx.addIssue({
          code: "custom",
          path: ["AI_BASE_URL"],
          message: "AI_BASE_URL must be a valid http(s) URL",
        });
      }
    }
  });

export interface AiConfig {
  readonly baseUrl: string;
  readonly model: string;
  readonly apiKey: string;
  readonly dailyCallBudget: number;
}

/**
 * Validate AI rater configuration. Returns null when none of AI_BASE_URL,
 * AI_MODEL or AI_API_KEY are set, which disables AI rating (heuristic fallback).
 * A partial configuration fails fast instead of silently disabling AI.
 */
export function parseAiConfig(source: EnvSource): AiConfig | null {
  const result = aiConfigSchema.safeParse(source);
  if (!result.success) {
    throw new EnvValidationError("worker", result.error);
  }
  const { AI_BASE_URL, AI_MODEL, AI_API_KEY, AI_DAILY_CALL_BUDGET } = result.data;
  if (AI_BASE_URL === undefined || AI_MODEL === undefined || AI_API_KEY === undefined) {
    return null;
  }
  return freezeEnv({
    baseUrl: AI_BASE_URL.replace(/\/+$/, ""),
    model: AI_MODEL,
    apiKey: AI_API_KEY,
    dailyCallBudget: AI_DAILY_CALL_BUDGET ?? DEFAULT_AI_DAILY_CALL_BUDGET,
  });
}

/**
 * Load AI config for the worker CLI. With no argument, `<repo root>/.env` is
 * loaded first (existing process.env values win), then process.env is parsed.
 */
export function loadAiConfig(source?: EnvSource): AiConfig | null {
  if (source === undefined) {
    loadRootEnvFile();
    return parseAiConfig(process.env);
  }
  return parseAiConfig(source);
}
