import { describe, expect, it } from "vitest";
import { EnvValidationError, loadGitHubTokens } from "./index";

describe("loadGitHubTokens", () => {
  it("returns a frozen empty list when GITHUB_TOKENS is unset or blank", () => {
    expect(loadGitHubTokens({})).toEqual([]);
    expect(loadGitHubTokens({ GITHUB_TOKENS: "" })).toEqual([]);
    expect(loadGitHubTokens({ GITHUB_TOKENS: " , " })).toEqual([]);
    expect(Object.isFrozen(loadGitHubTokens({ GITHUB_TOKENS: " , " }))).toBe(true);
  });

  it("trims, deduplicates and freezes tokens", () => {
    const tokens = loadGitHubTokens({ GITHUB_TOKENS: " token-a , token-b , token-a " });
    expect(tokens).toEqual(["token-a", "token-b"]);
    expect(Object.isFrozen(tokens)).toBe(true);
  });

  it("rejects malformed tokens without echoing their values", () => {
    let caught: unknown;
    try {
      loadGitHubTokens({ GITHUB_TOKENS: "secret-value with-space" });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(EnvValidationError);
    const error = caught as EnvValidationError;
    expect(error.variables).toEqual(["GITHUB_TOKENS"]);
    expect(error.message).not.toContain("secret-value");
  });
});
