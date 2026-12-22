import { describe, expect, it } from "vitest";
import { repoDetailHref } from "./repo-explorer";

describe("repoDetailHref", () => {
  it("builds the repo detail path and encodes segments", () => {
    expect(repoDetailHref("octocat/hello-world")).toBe("/repos/octocat/hello-world");
    expect(repoDetailHref("acme/a b")).toBe("/repos/acme/a%20b");
  });

  it("falls back to the Projects catalog for malformed names", () => {
    expect(repoDetailHref("")).toBe("/projects");
    expect(repoDetailHref("acme")).toBe("/projects");
    expect(repoDetailHref("acme/")).toBe("/projects");
    expect(repoDetailHref("/repo")).toBe("/projects");
    expect(repoDetailHref("a/b/c")).toBe("/projects");
  });
});
