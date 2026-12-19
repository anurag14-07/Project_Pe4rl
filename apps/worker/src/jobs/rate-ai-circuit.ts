/** Consecutive configuration-class failures that abort a rate-ai batch. */
export const RATE_AI_CIRCUIT_BREAKER_THRESHOLD = 3;

/** HTTP 4xx categories that indicate a bad AI endpoint or credentials. */
export const RATE_AI_CONFIGURATION_ERROR_CATEGORIES = new Set([
  "http_400",
  "http_401",
  "http_403",
  "http_404",
]);

export interface RateAiCircuitState {
  readonly category: string | null;
  readonly consecutive: number;
}

export const INITIAL_RATE_AI_CIRCUIT_STATE: RateAiCircuitState = Object.freeze({
  category: null,
  consecutive: 0,
});

export function isRateAiConfigurationError(category: string): boolean {
  return RATE_AI_CONFIGURATION_ERROR_CATEGORIES.has(category);
}

/**
 * Tracks consecutive failures of the same configuration-error category.
 * Any other failure category resets the sequence; provider successes are
 * reset explicitly by the caller via INITIAL_RATE_AI_CIRCUIT_STATE.
 */
export function recordRateAiCircuitFailure(
  state: RateAiCircuitState,
  category: string,
): { readonly state: RateAiCircuitState; readonly tripped: boolean } {
  if (!isRateAiConfigurationError(category)) {
    return { state: INITIAL_RATE_AI_CIRCUIT_STATE, tripped: false };
  }
  const consecutive = state.category === category ? state.consecutive + 1 : 1;
  const next: RateAiCircuitState = { category, consecutive };
  return {
    state: next,
    tripped: consecutive >= RATE_AI_CIRCUIT_BREAKER_THRESHOLD,
  };
}
