import { describe, expect, it } from "vitest";
import { parseRateAiArgs } from "./rate-ai-args";
import { formatRateAiDryRunFailure, formatRateAiSummary } from "./rate-ai-summary";

describe("rate-ai CLI summary", () => {
  it("prints error categories and the budget reset in UTC and local time", () => {
    const now = new Date("2026-12-18T22:13:00Z");
    const reset = new Date("2026-12-19T00:00:00Z");
    const pad = (value: number) => String(value).padStart(2, "0");
    const localReset = `${pad(reset.getHours())}:${pad(reset.getMinutes())} local`;
    const line = formatRateAiSummary(
      {
        itemsProcessed: 20,
        rated: 0,
        updated: 20,
        fallbacks: 20,
        skippedCurrent: 0,
        affectedRepos: 1,
        budgetExhausted: true,
        errors: [
          { kind: "http_404", message: "AI provider returned HTTP 404" },
          { kind: "invalid_json", message: "AI output was not valid rating JSON" },
          { kind: "http_404", message: "AI provider returned HTTP 404" },
          { kind: "budget", message: "Daily AI call budget exhausted" },
        ],
      },
      now,
    );
    expect(line).toBe(
      `rate-ai: scanned=20 rated=0 updated=20 fallbacks=20 skipped=0 affectedRepos=1 budgetExhausted=true errors=4 errorCategories=http_404:2,budget:1,invalid_json:1 budget day 2026-12-18 resets 2026-12-19 00:00 UTC / ${localReset}`,
    );
    expect(line).toContain("2026-12-19 00:00 UTC / ");
  });

  it("prints no categories when there are no errors", () => {
    const line = formatRateAiSummary(
      { itemsProcessed: 1, errors: [] },
      new Date("2026-12-18T00:00:00Z"),
    );
    expect(line).toContain(
      "errors=0 errorCategories=none budget day 2026-12-18 resets 2026-12-19 00:00 UTC",
    );
  });

  it("includes the circuit-breaker category when the batch was aborted", () => {
    const line = formatRateAiSummary(
      {
        itemsProcessed: 3,
        rated: 0,
        updated: 3,
        fallbacks: 3,
        errors: [{ kind: "http_404", message: "AI provider returned HTTP 404" }],
        circuitBreakerCategory: "http_404",
      },
      new Date("2026-12-21T01:00:00Z"),
    );
    expect(line).toContain(
      "errors=1 errorCategories=http_404:1 circuitBreaker=http_404 budget day 2026-12-21",
    );
  });

  it("prints only the provider response body in dry-run, truncated to 300 chars", () => {
    const body = `${"x".repeat(300)}extra`;
    const line = formatRateAiDryRunFailure({ kind: "http_404", responseBody: body });
    expect(line).toBe(`dry-run http_404: providerResponse=${"x".repeat(300)}`);
    expect(line).not.toContain("extra");
    expect(formatRateAiDryRunFailure({ kind: "network" })).toBeNull();
  });
});

describe("rate-ai CLI args", () => {
  it("defaults to a real run with no limit", () => {
    expect(parseRateAiArgs([])).toEqual({ dryRun: false });
  });

  it("parses --dry-run, --limit N and --limit=N", () => {
    expect(parseRateAiArgs(["--dry-run"])).toEqual({ dryRun: true });
    expect(parseRateAiArgs(["--limit", "5"])).toEqual({ dryRun: false, limit: 5 });
    expect(parseRateAiArgs(["--limit=7", "--dry-run"])).toEqual({ dryRun: true, limit: 7 });
  });

  it("rejects missing, malformed, out-of-range and unknown arguments", () => {
    expect(() => parseRateAiArgs(["--limit"])).toThrow("--limit requires a value");
    expect(() => parseRateAiArgs(["--limit", "0"])).toThrow("between 1 and 10000");
    expect(() => parseRateAiArgs(["--limit=abc"])).toThrow("positive whole number");
    expect(() => parseRateAiArgs(["--nope"])).toThrow("Unknown argument");
  });
});
