import { normalizeAiRating, parseAiRatingOutput } from "@osquest/core";
import {
  AI_MAX_OUTPUT_TOKENS,
  AI_TEMPERATURE,
  type AiCompletionClient,
  type AiCompletionResult,
} from "./client";
import type { AiRatingInput } from "./input";
import { buildRatingMessages } from "./prompt";

export const AI_RATE_MAX_ATTEMPTS = 3;
export const AI_RATE_RETRY_BACKOFF_MS: readonly number[] = Object.freeze([500, 1000]);

export type AiRateErrorKind = "budget_exhausted" | "invalid_output" | "provider_error" | "aborted";

/** Stable diagnostic categories stored in job_runs.stats.errors[].kind. */
export type AiRateErrorCategory =
  | "budget"
  | "invalid_json"
  | "network"
  | "timeout"
  | "aborted"
  | `http_${number}`
  | "provider_error";

export interface AiRateSuccess {
  readonly ok: true;
  readonly rating: number;
  readonly reason: string;
  readonly confidence: number;
  readonly attempts: number;
}

export interface AiRateFailure {
  readonly ok: false;
  readonly kind: AiRateErrorKind;
  readonly category: AiRateErrorCategory;
  readonly message: string;
  readonly attempts: number;
  /** True when a retry was blocked by the daily budget so the job stops the batch. */
  readonly budgetBlocked?: boolean;
  /** Provider response body for HTTP failures; printed only by --dry-run. */
  readonly responseBody?: string;
}

function failureCategory(completion: AiCompletionResult): AiRateErrorCategory {
  if (completion.ok) return "provider_error";
  switch (completion.kind) {
    case "timeout":
      return "timeout";
    case "network":
      return "network";
    case "http":
      return typeof completion.status === "number" ? `http_${completion.status}` : "provider_error";
    case "invalid_response":
      return "invalid_json";
    default:
      return "provider_error";
  }
}

/**
 * Only transient failures consume another attempt: network errors, timeouts,
 * 429 and 5xx. Configuration/auth 4xx responses and invalid output fail fast.
 */
export function isRetryableAiFailure(completion: AiCompletionResult): boolean {
  if (completion.ok) return false;
  switch (completion.kind) {
    case "network":
    case "timeout":
      return true;
    case "http": {
      const status = completion.status;
      return typeof status === "number" && (status === 429 || (status >= 500 && status <= 599));
    }
    default:
      return false;
  }
}

export type AiRateResult = AiRateSuccess | AiRateFailure;

export interface RateIssueWithAiDeps {
  readonly client: AiCompletionClient;
  readonly model: string;
  readonly consumeBudget: () => Promise<boolean>;
  readonly sleep: (ms: number) => Promise<void>;
  readonly signal?: AbortSignal;
}

/**
 * Rates one issue with up to three attempts. Each attempt consumes budget
 * before the provider call (retries count too). Only network, timeout, 429
 * and 5xx failures are retried; invalid output and other 4xx fail immediately.
 * Non-aborted outcomes return a typed result; only programmer errors throw.
 */
export async function rateIssueWithAi(
  input: AiRatingInput,
  deps: RateIssueWithAiDeps,
): Promise<AiRateResult> {
  const { messages } = buildRatingMessages(input);
  let attempts = 0;
  let lastFailure: AiRateFailure | null = null;

  for (let attempt = 0; attempt < AI_RATE_MAX_ATTEMPTS; attempt += 1) {
    if (deps.signal?.aborted) {
      return {
        ok: false,
        kind: "aborted",
        category: "aborted",
        message: "Shutdown signal",
        attempts,
      };
    }

    const allowed = await deps.consumeBudget();
    if (!allowed) {
      if (lastFailure !== null) {
        return { ...lastFailure, attempts, budgetBlocked: true };
      }
      return {
        ok: false,
        kind: "budget_exhausted",
        category: "budget",
        message: "Daily AI call budget exhausted",
        attempts,
        budgetBlocked: true,
      };
    }

    attempts += 1;
    let completion: AiCompletionResult;
    try {
      completion = await deps.client.complete({
        model: deps.model,
        messages,
        temperature: AI_TEMPERATURE,
        maxTokens: AI_MAX_OUTPUT_TOKENS,
      });
    } catch {
      completion = { ok: false as const, kind: "network" as const, message: "AI provider threw" };
    }

    if (completion.ok) {
      try {
        const parsed = parseAiRatingOutput(completion.content);
        return {
          ok: true,
          rating: normalizeAiRating(parsed.rating),
          reason: parsed.reason,
          confidence: parsed.confidence,
          attempts,
        };
      } catch {
        lastFailure = {
          ok: false,
          kind: "invalid_output",
          category: "invalid_json",
          message: "AI output was not valid rating JSON",
          attempts,
        };
        break;
      }
    }

    lastFailure = {
      ok: false,
      kind: "provider_error",
      category: failureCategory(completion),
      message: completion.message,
      attempts,
      ...(completion.responseBody !== undefined ? { responseBody: completion.responseBody } : {}),
    };

    if (!isRetryableAiFailure(completion)) {
      break;
    }

    if (attempt < AI_RATE_MAX_ATTEMPTS - 1) {
      const delay = AI_RATE_RETRY_BACKOFF_MS[attempt] ?? 0;
      if (delay > 0) {
        await deps.sleep(delay);
      }
    }
  }

  return (
    lastFailure ?? {
      ok: false,
      kind: "provider_error",
      category: "provider_error",
      message: "AI rating failed",
      attempts,
    }
  );
}
