import { describe, expect, it } from "vitest";
import { type GitHubError, isNotFound, isRetryable, isSchemaMismatch } from "./errors";
import { conditionalRequestKey, InMemoryETagStore } from "./etag-store";
import { err, ok } from "./result";

describe("result and error helpers", () => {
  it("wraps ok and err values", () => {
    expect(ok(42)).toEqual({ ok: true, value: 42 });
    expect(err("bad")).toEqual({ ok: false, error: "bad" });
  });

  it("exposes retryable flags and guards", () => {
    const base = { message: "x", method: "GET", url: "https://api.github.com/x", requestId: null };
    const notFound: GitHubError = {
      ...base,
      kind: "not_found",
      retryable: false,
      status: 404,
    };
    const rateLimited: GitHubError = {
      ...base,
      kind: "rate_limited",
      retryable: true,
      status: 403,
      resetAt: new Date(0),
      resource: "core",
    };
    const mismatch: GitHubError = {
      ...base,
      kind: "schema_mismatch",
      retryable: false,
      status: 200,
      issues: ["repo.id: expected string"],
    };
    expect(isNotFound(notFound)).toBe(true);
    expect(isNotFound(rateLimited)).toBe(false);
    expect(isRetryable(rateLimited)).toBe(true);
    expect(isRetryable(notFound)).toBe(false);
    expect(isSchemaMismatch(mismatch)).toBe(true);
  });
});

describe("InMemoryETagStore", () => {
  it("stores and deletes validators by conditional request key", async () => {
    const store = new InMemoryETagStore();
    const key = conditionalRequestKey("get", "https://api.github.com/repos/a/b");
    expect(key).toBe("GET https://api.github.com/repos/a/b");
    expect(await store.get(key)).toBeUndefined();

    const validator = {
      etag: '"abc"',
      lastModified: null,
      bodyHash: null,
      fetchedAt: new Date("2026-12-17T00:00:00Z"),
    };
    await store.set(key, validator);
    const loaded = await store.get(key);
    expect(loaded).toEqual(validator);
    expect(Object.isFrozen(loaded)).toBe(true);

    await store.delete?.(key);
    expect(await store.get(key)).toBeUndefined();
  });
});
