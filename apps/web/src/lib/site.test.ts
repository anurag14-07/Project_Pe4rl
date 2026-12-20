import { describe, expect, it } from "vitest";
import { pageTitle, SITE_NAME } from "./site";

describe("@osquest/web", () => {
  it("builds page titles from the site name", () => {
    expect(SITE_NAME).toBe("MUGEN");
    expect(pageTitle("Home")).toBe("Home · MUGEN");
  });
});
