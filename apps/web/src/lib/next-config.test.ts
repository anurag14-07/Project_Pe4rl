import { describe, expect, it } from "vitest";
import nextConfig from "../../next.config";

describe("next config", () => {
  it("disables the idle dev-tools indicator so its un-nonced shadow style cannot bypass the CSP", () => {
    expect(nextConfig.devIndicators).toBe(false);
  });
});
