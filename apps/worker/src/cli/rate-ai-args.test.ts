import { describe, expect, it } from "vitest";
import { parseRateAiArgs } from "./rate-ai-args";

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
