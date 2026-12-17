import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createGitHubClient } from "./client";
import { InMemoryETagStore } from "./etag-store";
import type { FetchLike } from "./http";
import { SearchLimiter } from "./search-limiter";

function fixture(path: string): unknown {
  return JSON.parse(
    readFileSync(new URL(`./fixtures/${path}`, import.meta.url), "utf8"),
  ) as unknown;
}

function jsonResponse(status: number, body: unknown, headers: Record<string, string> = {}) {
  const hasBody = status !== 204 && status !== 304;
  return new Response(hasBody ? JSON.stringify(body) : null, { status, headers });
}

describe("createGitHubClient", () => {
  it("wires REST, GraphQL, the ETag store and the search limiter", async () => {
    const calls: { readonly url: string; readonly headers: Headers; readonly method: string }[] =
      [];
    let repoCalls = 0;
    const fetch: FetchLike = async (input, init) => {
      const headers = new Headers(init?.headers);
      calls.push({ url: input, headers, method: init?.method ?? "GET" });
      if (input.endsWith("/repos/octocat/Hello-World")) {
        repoCalls += 1;
        if (repoCalls === 1) {
          return jsonResponse(200, fixture("rest/repo-active.json"), {
            etag: '"repo-v1"',
          });
        }
        return jsonResponse(304, null, { etag: '"repo-v1"' });
      }
      if (input.endsWith("/graphql")) {
        return jsonResponse(200, fixture("graphql/repo-overview.json"));
      }
      return jsonResponse(404, { message: "Not Found" });
    };

    const client = createGitHubClient({
      tokens: ["fake-token-a"],
      fetch,
      now: () => new Date("2026-12-17T00:00:00Z"),
      sleep: async () => undefined,
      random: () => 0.5,
    });
    expect(client.pool.size).toBe(1);
    expect(client.etagStore).toBeInstanceOf(InMemoryETagStore);
    expect(client.searchLimiter).toBeInstanceOf(SearchLimiter);

    const first = await client.rest.getRepo("octocat", "Hello-World");
    expect(first.ok && !first.value.notModified).toBe(true);
    const second = await client.rest.getRepo("octocat", "Hello-World");
    expect(second).toEqual({ ok: true, value: { notModified: true } });
    expect(calls[1]?.headers.get("if-none-match")).toBe('"repo-v1"');
    expect(calls[0]?.headers.get("authorization")).toBe("Bearer fake-token-a");

    const overview = await client.graphql.repoOverview("octocat", "Hello-World");
    expect(overview.ok).toBe(true);
    if (overview.ok) {
      expect(overview.value.repo.githubId).toBe(1296269n);
    }
    expect(calls[2]?.url).toBe("https://api.github.com/graphql");
    expect(calls[2]?.method).toBe("POST");
    expect(calls[2]?.headers.get("authorization")).toBe("Bearer fake-token-a");
  });

  it("requires at least one token", () => {
    expect(() => createGitHubClient({ tokens: [] })).toThrow(/at least one token/);
  });
});
