import { describe, expect, it } from "vitest";
import { assertDirectDatabaseUrl } from "../boss";
import { dueIntervalMinutes } from "../store";
import { parseMaintainerLogins, readmeExcerpt } from "./helpers";

describe("parseMaintainerLogins", () => {
  it("keeps individual owners, skips orgs, emails and comments", () => {
    const content = [
      "# comment @ignored",
      "* @alice @octocat",
      "*.ts @bob-service",
      "docs/ @org/team someone@example.com",
      "!secret.txt @mallory",
    ].join("\n");
    expect(parseMaintainerLogins(content)).toEqual(["alice", "octocat", "bob-service"]);
  });
});

describe("readmeExcerpt", () => {
  it("extracts the first meaningful paragraph", () => {
    const excerpt = readmeExcerpt(
      "# Title\n\nThis project helps beginners find a first open source contribution quickly and safely.\n\n## More",
    );
    expect(excerpt).toContain("beginners");
    expect(excerpt).not.toContain("#");
  });
});

describe("assertDirectDatabaseUrl", () => {
  it("rejects pooler hosts without echoing the URL", () => {
    expect(() =>
      assertDirectDatabaseUrl("postgresql://user:secret@ep-example-pooler.aws.neon.tech/db"),
    ).toThrow(/pooler/);
    expect(() =>
      assertDirectDatabaseUrl("postgresql://user:secret@ep-example.aws.neon.tech/db"),
    ).not.toThrow();
    try {
      assertDirectDatabaseUrl("postgresql://user:secret@ep-example-pooler.aws.neon.tech/db");
    } catch (error) {
      expect(error instanceof Error ? error.message : "").not.toContain("secret");
    }
  });
});

describe("dueIntervalMinutes", () => {
  const now = new Date("2026-12-17T12:00:00Z");
  it("listed hot repos sync more often than quiet ones; hidden repeats weekly", () => {
    expect(dueIntervalMinutes({ status: "listed", trendingScore: "2", pushedAt: null }, now)).toBe(
      45,
    );
    expect(
      dueIntervalMinutes(
        { status: "listed", trendingScore: "0", pushedAt: new Date("2020-01-01T00:00:00Z") },
        now,
      ),
    ).toBe(24 * 60);
    expect(dueIntervalMinutes({ status: "hidden", trendingScore: "0", pushedAt: null }, now)).toBe(
      7 * 24 * 60,
    );
  });
});
