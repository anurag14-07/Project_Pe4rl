import type { AiConfig } from "@osquest/config";
import { type AiCompletionClient, createOpenAiCompatibleClient } from "./client";

export interface AiRuntime {
  readonly config: AiConfig;
  readonly client: AiCompletionClient;
  readonly sleep: (ms: number) => Promise<void>;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/** Builds the worker's AI runtime; null when AI env vars are unset. */
export function createAiRuntime(
  config: AiConfig | null,
  options?: {
    readonly client?: AiCompletionClient;
    readonly sleep?: (ms: number) => Promise<void>;
    readonly fetchFn?: typeof fetch;
  },
): AiRuntime | null {
  if (config === null) {
    return null;
  }
  return {
    config,
    client:
      options?.client ??
      createOpenAiCompatibleClient({
        baseUrl: config.baseUrl,
        apiKey: config.apiKey,
        ...(options?.fetchFn !== undefined ? { fetchFn: options.fetchFn } : {}),
      }),
    sleep: options?.sleep ?? defaultSleep,
  };
}
