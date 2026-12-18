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
  readonly message: string;
  readonly attempts: number;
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
 * before the provider call (retries count too). Invalid output is a failure.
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
      return { ok: false, kind: "aborted", message: "Shutdown signal", attempts };
    }

    const allowed = await deps.consumeBudget();
    if (!allowed) {
      return {
        ok: false,
        kind: "budget_exhausted",
        message: "Daily AI call budget exhausted",
        attempts,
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
          message: "AI output was not valid rating JSON",
          attempts,
        };
      }
    } else {
      lastFailure = {
        ok: false,
        kind: "provider_error",
        message: completion.message,
        attempts,
      };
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
      message: "AI rating failed",
      attempts,
    }
  );
}
