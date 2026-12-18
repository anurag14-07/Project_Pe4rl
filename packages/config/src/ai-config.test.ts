import { describe, expect, it } from "vitest";
import { DEFAULT_AI_DAILY_CALL_BUDGET, EnvValidationError, parseAiConfig } from "./index";

const complete = {
  AI_BASE_URL: "https://ai.example/v1/",
  AI_MODEL: "example-model",
  AI_API_KEY: "test-ai-key",
};

describe("parseAiConfig", () => {
  it("returns null when no AI variables are set", () => {
    expect(parseAiConfig({})).toBeNull();
    expect(parseAiConfig({ AI_BASE_URL: "  ", AI_MODEL: "", AI_API_KEY: "" })).toBeNull();
  });

  it("parses a complete config and defaults the daily budget to 500", () => {
    const config = parseAiConfig(complete);
    expect(config).toEqual({
      baseUrl: "https://ai.example/v1",
      model: "example-model",
      apiKey: "test-ai-key",
      dailyCallBudget: DEFAULT_AI_DAILY_CALL_BUDGET,
    });
    expect(DEFAULT_AI_DAILY_CALL_BUDGET).toBe(500);
    expect(Object.isFrozen(config)).toBe(true);
  });

  it("honors an explicit daily budget", () => {
    expect(parseAiConfig({ ...complete, AI_DAILY_CALL_BUDGET: "25" })?.dailyCallBudget).toBe(25);
  });

  it("fails fast naming missing AI variables without echoing values", () => {
    let caught: unknown;
    try {
      parseAiConfig({ AI_BASE_URL: complete.AI_BASE_URL });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(EnvValidationError);
    const error = caught as EnvValidationError;
    expect(error.variables).toEqual(expect.arrayContaining(["AI_MODEL", "AI_API_KEY"]));
    expect(error.message).not.toContain(complete.AI_BASE_URL);
  });

  it("rejects malformed URLs and budgets", () => {
    expect(() => parseAiConfig({ ...complete, AI_BASE_URL: "ftp://ai.example" })).toThrow(
      EnvValidationError,
    );
    expect(() => parseAiConfig({ ...complete, AI_DAILY_CALL_BUDGET: "0" })).toThrow(
      EnvValidationError,
    );
    expect(() => parseAiConfig({ ...complete, AI_DAILY_CALL_BUDGET: "many" })).toThrow(
      EnvValidationError,
    );
  });
});
