import { describe, expect, it } from "vitest";
import {
  INITIAL_RATE_AI_CIRCUIT_STATE,
  isRateAiConfigurationError,
  RATE_AI_CIRCUIT_BREAKER_THRESHOLD,
  recordRateAiCircuitFailure,
} from "./rate-ai-circuit";

describe("rate-ai configuration-error circuit breaker", () => {
  it("opens after three consecutive failures of the same 4xx category", () => {
    expect(RATE_AI_CIRCUIT_BREAKER_THRESHOLD).toBe(3);
    let state = INITIAL_RATE_AI_CIRCUIT_STATE;
    for (const category of ["http_400", "http_401", "http_403", "http_404"]) {
      expect(isRateAiConfigurationError(category)).toBe(true);
      state = INITIAL_RATE_AI_CIRCUIT_STATE;
      const first = recordRateAiCircuitFailure(state, category);
      expect(first.tripped).toBe(false);
      const second = recordRateAiCircuitFailure(first.state, category);
      expect(second.tripped).toBe(false);
      const third = recordRateAiCircuitFailure(second.state, category);
      expect(third.tripped).toBe(true);
      expect(third.state).toEqual({ category, consecutive: 3 });
    }
  });

  it("resets on a different category or a non-configuration failure", () => {
    const first = recordRateAiCircuitFailure(INITIAL_RATE_AI_CIRCUIT_STATE, "http_404");
    const second = recordRateAiCircuitFailure(first.state, "http_404");

    const differentCategory = recordRateAiCircuitFailure(second.state, "http_403");
    expect(differentCategory.tripped).toBe(false);
    expect(differentCategory.state).toEqual({ category: "http_403", consecutive: 1 });

    const transient = recordRateAiCircuitFailure(second.state, "http_503");
    expect(transient.tripped).toBe(false);
    expect(transient.state).toEqual(INITIAL_RATE_AI_CIRCUIT_STATE);

    const network = recordRateAiCircuitFailure(second.state, "network");
    expect(network.state).toEqual(INITIAL_RATE_AI_CIRCUIT_STATE);

    const nonConfiguration = recordRateAiCircuitFailure(second.state, "http_429");
    expect(nonConfiguration.state).toEqual(INITIAL_RATE_AI_CIRCUIT_STATE);
  });
});
