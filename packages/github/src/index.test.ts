import { describe, expect, it } from "vitest";
import { PACKAGE_NAME } from "./index";

describe("@osquest/github", () => {
  it("exposes its package marker", () => {
    expect(PACKAGE_NAME).toBe("@osquest/github");
  });
});
