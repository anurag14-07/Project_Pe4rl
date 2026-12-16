import { describe, expect, it } from "vitest";
import { PACKAGE_NAME } from "./index";

describe("@osquest/core", () => {
  it("exposes its package marker", () => {
    expect(PACKAGE_NAME).toBe("@osquest/core");
  });
});
