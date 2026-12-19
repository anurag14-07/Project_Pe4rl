import { z } from "zod";
import type { ChatMessage } from "./prompt";

export const AI_REQUEST_TIMEOUT_MS = 30_000;
export const AI_TEMPERATURE = 0;
export const AI_MAX_OUTPUT_TOKENS = 400;
export const AI_ERROR_BODY_MAX_CHARS = 300;

/** Keeps provider error diagnostics short and safe to print in dry-run output. */
export function truncateAiResponseBody(body: string): string {
  return body.slice(0, AI_ERROR_BODY_MAX_CHARS);
}

export interface AiCompletionRequest {
  readonly model: string;
  readonly messages: readonly ChatMessage[];
  readonly temperature: number;
  readonly maxTokens: number;
}

export type AiCompletionErrorKind = "timeout" | "network" | "http" | "invalid_response";

export type AiCompletionResult =
  | { readonly ok: true; readonly content: string }
  | {
      readonly ok: false;
      readonly kind: AiCompletionErrorKind;
      readonly message: string;
      readonly status?: number;
      /** Provider response body for HTTP failures, truncated for dry-run diagnostics. */
      readonly responseBody?: string;
    };

/** Minimal provider boundary; tests inject a fake implementation. */
export interface AiCompletionClient {
  complete(request: AiCompletionRequest): Promise<AiCompletionResult>;
}

const chatCompletionResponseSchema = z.object({
  choices: z
    .array(
      z.object({
        message: z.object({
          content: z.string(),
        }),
      }),
    )
    .min(1),
});

export interface OpenAiCompatibleClientOptions {
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly fetchFn?: typeof fetch;
  readonly timeoutMs?: number;
}

/**
 * OpenAI-compatible `/chat/completions` client over fetch. Sends temperature 0
 * and max_tokens 400, and intentionally omits `response_format`. Errors never
 * include the API key or raw response bodies.
 */
export function createOpenAiCompatibleClient(
  options: OpenAiCompatibleClientOptions,
): AiCompletionClient {
  const baseUrl = options.baseUrl.replace(/\/+$/, "");
  const fetchFn = options.fetchFn ?? ((...args) => globalThis.fetch(...args));
  const timeoutMs = options.timeoutMs ?? AI_REQUEST_TIMEOUT_MS;

  return {
    async complete(request: AiCompletionRequest): Promise<AiCompletionResult> {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        let response: Response;
        try {
          response = await fetchFn(`${baseUrl}/chat/completions`, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              authorization: `Bearer ${options.apiKey}`,
            },
            body: JSON.stringify({
              model: request.model,
              messages: request.messages,
              temperature: request.temperature,
              max_tokens: request.maxTokens,
            }),
            signal: controller.signal,
          });
        } catch (error) {
          if (
            controller.signal.aborted ||
            (error instanceof Error && error.name === "AbortError")
          ) {
            return { ok: false, kind: "timeout", message: "AI provider request timed out" };
          }
          return { ok: false, kind: "network", message: "AI provider request failed" };
        }

        if (!response.ok) {
          let responseBody: string | undefined;
          try {
            const text = await response.text();
            if (text.length > 0) {
              responseBody = truncateAiResponseBody(text);
            }
          } catch {
            responseBody = undefined;
          }
          return {
            ok: false,
            kind: "http",
            message: `AI provider returned HTTP ${response.status}`,
            status: response.status,
            ...(responseBody !== undefined ? { responseBody } : {}),
          };
        }

        let json: unknown;
        try {
          json = await response.json();
        } catch {
          return {
            ok: false,
            kind: "invalid_response",
            message: "AI provider response was not valid JSON",
          };
        }
        const parsed = chatCompletionResponseSchema.safeParse(json);
        if (!parsed.success) {
          return {
            ok: false,
            kind: "invalid_response",
            message: "AI provider response did not match expected shape",
          };
        }
        const content = parsed.data.choices[0]?.message.content;
        if (content === undefined) {
          return {
            ok: false,
            kind: "invalid_response",
            message: "AI provider response had no message content",
          };
        }
        return { ok: true, content };
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
