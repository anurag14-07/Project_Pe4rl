import { describe, expect, it } from "vitest";
import { normalizeInternalCallbackUrl, resolveAuthRedirect, safeCallbackUrl } from "./callback-url";

const BASE = "https://osquest.example";

describe("normalizeInternalCallbackUrl", () => {
  it("accepts same-origin relative paths with query and hash", () => {
    expect(normalizeInternalCallbackUrl("/claims")).toBe("/claims");
    expect(normalizeInternalCallbackUrl("/claims?status=active")).toBe("/claims?status=active");
    expect(
      normalizeInternalCallbackUrl("/api/claims/start?issue=11111111-1111-4111-8111-111111111111"),
    ).toBe("/api/claims/start?issue=11111111-1111-4111-8111-111111111111");
    expect(normalizeInternalCallbackUrl("/claims?status=merged#top")).toBe(
      "/claims?status=merged#top",
    );
    expect(normalizeInternalCallbackUrl("/")).toBe("/");
  });

  it("rejects external URLs, protocol-relative URLs and scheme tricks", () => {
    const rejected = [
      "https://evil.example/claims",
      "http://osquest.example/claims",
      "//evil.example",
      "///evil.example",
      "////evil.example",
      "/\\evil.example",
      "\\evil.example",
      "/claims\\..\\evil",
      "javascript:alert(1)",
      "data:text/html,<script>alert(1)</script>",
      "https://osquest.example@evil.example/claims",
      "/%2f%2fevil.example",
      "/%2F%2Fevil.example/path",
      "/%5cevil.example",
      "claims",
      "",
      " /claims",
      "/claims ",
      "/claims\nLocation: https://evil.example",
      `/claims${String.fromCharCode(0)}`,
      null,
      undefined,
      42,
    ];
    for (const value of rejected) {
      expect(normalizeInternalCallbackUrl(value), String(value)).toBeNull();
    }
  });

  it("rejects overlong values and malformed percent-encoding", () => {
    expect(normalizeInternalCallbackUrl(`/${"a".repeat(2048)}`)).toBeNull();
    expect(normalizeInternalCallbackUrl("/%E0%A4%A")).toBeNull();
  });
});

describe("safeCallbackUrl", () => {
  it("returns the normalized path or the safe fallback", () => {
    expect(safeCallbackUrl("/claims?status=active", "/claims")).toBe("/claims?status=active");
    expect(safeCallbackUrl("https://evil.example", "/claims")).toBe("/claims");
    expect(safeCallbackUrl("//evil.example", "/claims")).toBe("/claims");
    expect(safeCallbackUrl(undefined, "/claims")).toBe("/claims");
    expect(safeCallbackUrl("https://evil.example", "//evil.example")).toBe("/");
  });
});

describe("resolveAuthRedirect", () => {
  it("resolves safe relative callbacks against the base origin", () => {
    expect(resolveAuthRedirect("/claims", BASE)).toBe("https://osquest.example/claims");
    expect(resolveAuthRedirect("/api/claims/start?issue=abc", BASE)).toBe(
      "https://osquest.example/api/claims/start?issue=abc",
    );
  });

  it("keeps absolute URLs only when they match the base origin", () => {
    expect(resolveAuthRedirect("https://osquest.example/claims?status=active", BASE)).toBe(
      "https://osquest.example/claims?status=active",
    );
    expect(resolveAuthRedirect("https://evil.example/claims", BASE)).toBe(BASE);
    expect(resolveAuthRedirect("http://osquest.example/claims", BASE)).toBe(BASE);
    expect(resolveAuthRedirect("https://osquest.example.evil.example/", BASE)).toBe(BASE);
    expect(resolveAuthRedirect("https://user:pass@osquest.example/claims", BASE)).toBe(BASE);
  });

  it("rejects protocol-relative, backslash and non-http schemes by falling back to baseUrl", () => {
    const attempts = [
      "//evil.example/claims",
      "///evil.example",
      "/\\evil.example",
      "\\evil.example",
      "/%2f%2fevil.example",
      "javascript:alert(1)",
      "data:text/html,<script>alert(1)</script>",
      "ftp://osquest.example/claims",
      "not a url",
    ];
    for (const attempt of attempts) {
      expect(resolveAuthRedirect(attempt, BASE), attempt).toBe(BASE);
    }
  });

  it("fails closed when the base URL is invalid or non-http", () => {
    expect(resolveAuthRedirect("/claims", "not a url")).toBe("/");
    expect(resolveAuthRedirect("/claims", "javascript:alert(1)")).toBe("/");
  });
});
