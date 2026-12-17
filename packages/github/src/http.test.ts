import { describe, expect, it } from "vitest";
import { InMemoryETagStore } from "./etag-store";
import { type FetchLike, GitHubHttp, type HttpClientOptions } from "./http";
import { SearchLimiter } from "./search-limiter";

const TOKENS = ["fake-token-a", "fake-token-b", "fake-token-c"] as const;

interface RecordedCall {
  readonly url: string;
  readonly method: string;
  readonly headers: Headers;
  readonly body: string | undefined;
}

function response(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  const hasBody = status !== 204 && status !== 304;
  return new Response(hasBody ? JSON.stringify(body) : null, { status, headers });
}

function setup(
  handler: (call: RecordedCall, index: number) => Promise<Response> | Response,
  options: {
    readonly tokens?: readonly string[];
    readonly autoAdvanceSleep?: boolean;
    readonly overrides?: {
      readonly timeoutMs?: number;
      readonly maxAttempts?: number;
      readonly maxSecondaryAttempts?: number;
      readonly maxRedirects?: number;
      readonly quotaPolicy?: "fail" | "wait";
      readonly waitForSearchSlot?: boolean;
      readonly etagStore?: InMemoryETagStore;
      readonly searchLimiter?: SearchLimiter;
      readonly random?: () => number;
    };
  } = {},
) {
  const calls: RecordedCall[] = [];
  let current = new Date("2026-12-17T00:00:00Z").getTime();
  const sleeps: number[] = [];
  const now = () => new Date(current);
  const fetch: FetchLike = async (input, init) => {
    const headers = new Headers(init?.headers);
    const call: RecordedCall = {
      url: input,
      method: init?.method ?? "GET",
      headers,
      body: typeof init?.body === "string" ? init.body : undefined,
    };
    calls.push(call);
    return handler(call, calls.length - 1);
  };
  const baseOptions: HttpClientOptions = {
    tokens: options.tokens ?? TOKENS,
    fetch,
    now,
    sleep: async (ms) => {
      sleeps.push(ms);
      if (options.autoAdvanceSleep === true) {
        current += ms;
      }
    },
    random: options.overrides?.random ?? (() => 0.5),
  };
  const merged: HttpClientOptions = {
    ...baseOptions,
    ...options.overrides,
  };
  const http = new GitHubHttp(merged);
  return {
    http,
    calls,
    sleeps,
    advance(ms: number) {
      current += ms;
    },
    now,
  };
}

function authTokens(calls: readonly RecordedCall[]): string[] {
  return calls.map((call) => call.headers.get("authorization") ?? "");
}

describe("GitHubHttp", () => {
  it("spreads requests round-robin and skips exhausted tokens", async () => {
    const ctx = setup((_call, index) =>
      response(
        200,
        { ok: true },
        {
          "x-ratelimit-limit": "5000",
          "x-ratelimit-remaining": index === 0 ? "0" : "4999",
          "x-ratelimit-reset": String(Math.floor(Date.parse("2026-12-17T01:00:00Z") / 1000)),
        },
      ),
    );

    for (let i = 0; i < 4; i += 1) {
      const result = await ctx.http.request({
        method: "GET",
        url: "https://api.github.com/rate_limit",
        resource: "core",
      });
      expect(result.ok).toBe(true);
    }
    expect(authTokens(ctx.calls)).toEqual([
      "Bearer fake-token-a",
      "Bearer fake-token-b",
      "Bearer fake-token-c",
      "Bearer fake-token-b",
    ]);
  });

  it("rotates to another token on a primary rate-limit response", async () => {
    const ctx = setup((_call, index) => {
      if (index === 0) {
        return response(
          403,
          { message: "API rate limit exceeded" },
          {
            "x-ratelimit-limit": "5000",
            "x-ratelimit-remaining": "0",
            "x-ratelimit-reset": String(Math.floor(Date.parse("2026-12-17T01:00:00Z") / 1000)),
            "x-github-request-id": "req-1",
          },
        );
      }
      return response(200, { ok: true }, { "x-ratelimit-remaining": "4999" });
    });

    const result = await ctx.http.request({
      method: "GET",
      url: "https://api.github.com/rate_limit",
      resource: "core",
    });
    expect(result.ok).toBe(true);
    expect(authTokens(ctx.calls)).toEqual(["Bearer fake-token-a", "Bearer fake-token-b"]);
  });

  it("returns RateLimited with resetAt when every token is exhausted", async () => {
    const resetEpoch = Math.floor(Date.parse("2026-12-17T01:00:00Z") / 1000);
    const ctx = setup(
      () =>
        response(
          403,
          { message: "API rate limit exceeded" },
          {
            "x-ratelimit-limit": "5000",
            "x-ratelimit-remaining": "0",
            "x-ratelimit-reset": String(resetEpoch),
            "x-github-request-id": "req-limited",
          },
        ),
      { tokens: ["only-token"] },
    );

    const result = await ctx.http.request({
      method: "GET",
      url: "https://api.github.com/repos/a/b",
      resource: "core",
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.kind).toBe("rate_limited");
      expect(result.error.retryable).toBe(true);
      if (result.error.kind === "rate_limited") {
        expect(result.error.resetAt.getTime()).toBe(resetEpoch * 1000);
        expect(result.error.url).toBe("https://api.github.com/repos/a/b");
      }
    }
    expect(ctx.calls).toHaveLength(1);
  });

  it("honors retry-after on a secondary rate limit and retries", async () => {
    const ctx = setup((_call, index) => {
      if (index === 0) {
        return response(
          403,
          { message: "You have exceeded a secondary rate limit" },
          { "retry-after": "2", "x-github-request-id": "req-secondary" },
        );
      }
      return response(200, { ok: true });
    });

    const result = await ctx.http.request({
      method: "GET",
      url: "https://api.github.com/repos/a/b",
      resource: "core",
    });
    expect(result.ok).toBe(true);
    expect(ctx.sleeps).toEqual([2000]);
    expect(ctx.calls).toHaveLength(2);
  });

  it("backs off exponentially on repeated secondary limits and then returns SecondaryRateLimited", async () => {
    const ctx = setup(
      () =>
        response(
          403,
          { message: "You have exceeded a secondary rate limit" },
          { "retry-after": "1" },
        ),
      { overrides: { maxSecondaryAttempts: 2 } },
    );

    const result = await ctx.http.request({
      method: "GET",
      url: "https://api.github.com/repos/a/b",
      resource: "core",
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.kind).toBe("secondary_rate_limited");
      expect(result.error.retryable).toBe(true);
      if (result.error.kind === "secondary_rate_limited") {
        expect(result.error.retryAfterSeconds).toBe(1);
        expect(result.error.retryAt.getTime()).toBe(Date.parse("2026-12-17T00:00:00Z") + 4000);
      }
    }
    expect(ctx.sleeps).toEqual([1000, 2000]);
    expect(ctx.calls).toHaveLength(3);
  });

  it("waits at least one minute for a secondary limit without retry-after", async () => {
    const ctx = setup(
      () => response(403, { message: "You have exceeded a secondary rate limit" }),
      { overrides: { maxSecondaryAttempts: 0 } },
    );
    const result = await ctx.http.request({
      method: "GET",
      url: "https://api.github.com/repos/a/b",
      resource: "core",
    });
    expect(result.ok).toBe(false);
    if (!result.ok && result.error.kind === "secondary_rate_limited") {
      expect(result.error.retryAt.getTime() - ctx.now().getTime()).toBe(60_000);
      expect(result.error.retryAfterSeconds).toBeNull();
    }
    expect(ctx.sleeps).toEqual([]);
  });

  it("retries 5xx responses with backoff and succeeds", async () => {
    const ctx = setup((_call, index) => {
      if (index === 0) {
        return response(502, { message: "Bad gateway" });
      }
      return response(200, { ok: true });
    });
    const result = await ctx.http.request({
      method: "GET",
      url: "https://api.github.com/repos/a/b",
      resource: "core",
    });
    expect(result.ok).toBe(true);
    expect(ctx.sleeps).toHaveLength(1);
    expect(ctx.sleeps[0]).toBeGreaterThan(0);
    expect(ctx.calls).toHaveLength(2);
  });

  it("returns Transient after exhausting 5xx retries", async () => {
    const ctx = setup(() => response(503, { message: "Service unavailable" }), {
      overrides: { maxAttempts: 2 },
    });
    const result = await ctx.http.request({
      method: "GET",
      url: "https://api.github.com/repos/a/b",
      resource: "core",
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.kind).toBe("transient");
      expect(result.error.retryable).toBe(true);
      if (result.error.kind === "transient") {
        expect(result.error.status).toBe(503);
      }
    }
    expect(ctx.sleeps).toHaveLength(1);
    expect(ctx.calls).toHaveLength(2);
  });

  it("retries network errors and reports Transient when they persist", async () => {
    const ctx = setup(
      () => {
        throw new Error("socket closed");
      },
      { overrides: { maxAttempts: 3, random: () => 0.5 } },
    );
    const result = await ctx.http.request({
      method: "GET",
      url: "https://api.github.com/repos/a/b",
      resource: "core",
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.kind).toBe("transient");
      if (result.error.kind === "transient") {
        expect(result.error.status).toBeNull();
        expect(result.error.causeCode).toBe("network_error");
      }
    }
    expect(ctx.sleeps).toEqual([188, 375]);
    expect(ctx.calls).toHaveLength(3);
  });

  it("times out a stalled request", async () => {
    const ctx = setup(
      () =>
        new Promise<Response>((_resolve, reject) => {
          // The abort handler is attached below via the fetch signal.
          reject(new Error("should be replaced"));
        }),
      { overrides: { timeoutMs: 5, maxAttempts: 1 } },
    );
    // Replace fetch with one that rejects only when the abort signal fires.
    const stallingHttp = new GitHubHttp({
      tokens: ["token"],
      fetch: (_input, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
        }),
      now: ctx.now,
      sleep: async () => undefined,
      random: () => 0.5,
      timeoutMs: 5,
      maxAttempts: 1,
    });
    const result = await stallingHttp.request({
      method: "GET",
      url: "https://api.github.com/repos/a/b",
      resource: "core",
    });
    expect(result.ok).toBe(false);
    if (!result.ok && result.error.kind === "transient") {
      expect(result.error.causeCode).toBe("timeout");
    }
  });

  it("maps 404 to NotFound and plain 403/422 to Forbidden", async () => {
    const notFound = setup(() => response(404, { message: "Not Found" }));
    const deleted = await notFound.http.request({
      method: "GET",
      url: "https://api.github.com/repos/a/b",
      resource: "core",
    });
    expect(deleted.ok).toBe(false);
    if (!deleted.ok) {
      expect(deleted.error.kind).toBe("not_found");
      expect(deleted.error.retryable).toBe(false);
    }

    const forbidden = setup(() => response(403, { message: "Resource not accessible" }));
    const denied = await forbidden.http.request({
      method: "GET",
      url: "https://api.github.com/repos/a/b",
      resource: "core",
    });
    expect(denied.ok).toBe(false);
    if (!denied.ok) {
      expect(denied.error.kind).toBe("forbidden");
      expect(denied.error.status).toBe(403);
    }

    const unprocessable = setup(() => response(422, { message: "Validation Failed" }));
    const invalid = await unprocessable.http.request({
      method: "GET",
      url: "https://api.github.com/repos/a/b",
      resource: "core",
    });
    expect(invalid.ok).toBe(false);
    if (!invalid.ok) {
      expect(invalid.error.kind).toBe("forbidden");
      expect(invalid.error.status).toBe(422);
    }
  });

  it("never includes a token or Authorization header in errors", async () => {
    const secret = "fake-token-secret";
    const ctx = setup(
      () =>
        response(
          403,
          { message: `Token ${secret} is not allowed` },
          { "x-github-request-id": "r1" },
        ),
      { tokens: [secret] },
    );
    const result = await ctx.http.request({
      method: "GET",
      url: "https://api.github.com/repos/a/b",
      resource: "core",
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.message).not.toContain(secret);
      expect(result.error.message).toContain("[REDACTED]");
      expect(JSON.stringify(result.error)).not.toContain(secret);
      expect(JSON.stringify(result.error).toLowerCase()).not.toContain("authorization");
    }
  });

  it("uses ETag validators and returns notModified on 304", async () => {
    const store = new InMemoryETagStore();
    const ctx = setup(
      (_call, index) => {
        if (index === 0) {
          return response(200, { id: 1 }, { etag: '"v1"' });
        }
        return response(304, null, { etag: '"v1"' });
      },
      { overrides: { etagStore: store } },
    );
    const spec = {
      method: "GET" as const,
      url: "https://api.github.com/repos/a/b",
      resource: "core" as const,
      conditional: true,
    };
    const first = await ctx.http.request(spec);
    expect(first.ok && first.value.notModified).toBe(false);
    expect(ctx.calls[0]?.headers.get("if-none-match")).toBeNull();

    ctx.advance(5_000);
    const second = await ctx.http.request(spec);
    expect(second.ok).toBe(true);
    if (second.ok) {
      expect(second.value.notModified).toBe(true);
      expect(second.value.status).toBe(304);
    }
    expect(ctx.calls[1]?.headers.get("if-none-match")).toBe('"v1"');
    const validator = await store.get("GET https://api.github.com/repos/a/b");
    expect(validator?.fetchedAt.getTime()).toBe(Date.parse("2026-12-17T00:00:05Z"));
  });

  it("follows redirects only within https://api.github.com and keeps auth there", async () => {
    const allowed = setup((_call, index) => {
      if (index === 0) {
        return response(301, {}, { location: "https://api.github.com/repositories/42" });
      }
      return response(200, { id: 42 });
    });
    const result = await allowed.http.request({
      method: "GET",
      url: "https://api.github.com/repos/old/name",
      resource: "core",
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.finalUrl).toBe("https://api.github.com/repositories/42");
    }
    expect(allowed.calls).toHaveLength(2);
    expect(allowed.calls[1]?.headers.get("authorization")).toBe("Bearer fake-token-a");

    const refused = setup(() => response(301, {}, { location: "https://evil.example/collect" }));
    const refusedResult = await refused.http.request({
      method: "GET",
      url: "https://api.github.com/repos/old/name",
      resource: "core",
    });
    expect(refusedResult.ok).toBe(false);
    if (!refusedResult.ok) {
      expect(refusedResult.error.kind).toBe("forbidden");
      expect(refusedResult.error.message).toContain("evil.example");
    }
    expect(refused.calls).toHaveLength(1);
    expect(refused.calls.every((call) => call.url.startsWith("https://api.github.com/"))).toBe(
      true,
    );
  });

  it("rejects protocol-relative redirects to other hosts without fetching them", async () => {
    const ctx = setup(() => response(301, {}, { location: "//evil.example/collect" }));
    const result = await ctx.http.request({
      method: "GET",
      url: "https://api.github.com/repos/old/name",
      resource: "core",
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.kind).toBe("forbidden");
    }
    expect(ctx.calls).toHaveLength(1);
    expect(ctx.calls.some((call) => call.url.includes("evil.example"))).toBe(false);
  });

  it("fails search requests with RateLimited when the limiter is full and not waiting", async () => {
    let current = new Date("2026-12-17T00:00:00Z").getTime();
    const now = () => new Date(current);
    const limiter = new SearchLimiter({ now, limitPerWindow: 1 });
    let fetches = 0;
    const http = new GitHubHttp({
      tokens: ["token"],
      fetch: async () => {
        fetches += 1;
        return response(200, { items: [] });
      },
      now,
      sleep: async (ms) => {
        current += ms;
      },
      random: () => 0.5,
      searchLimiter: limiter,
      waitForSearchSlot: false,
    });
    const spec = {
      method: "GET" as const,
      url: "https://api.github.com/search/repositories",
      resource: "search" as const,
    };
    const first = await http.request(spec);
    expect(first.ok).toBe(true);
    current += 10_000;
    const second = await http.request(spec);
    expect(second.ok).toBe(false);
    if (!second.ok && second.error.kind === "rate_limited") {
      expect(second.error.resource).toBe("search");
      expect(second.error.resetAt.getTime()).toBe(Date.parse("2026-12-17T00:01:00Z"));
    }
    expect(fetches).toBe(1);
  });
});
