import { describe, expect, it } from "vitest";
import {
  DEFAULT_MAX_JSON_BODY_BYTES,
  jsonErrorResponse,
  rateLimitedResponse,
  readBoundedJsonBody,
  validateSameOriginJsonMutation,
} from "./http-boundary";

const SITE_URL = "https://osquest.test";

function postRequest(body: string, headers: Record<string, string> = {}): Request {
  return new Request("https://osquest.test/api/test", {
    method: "POST",
    headers: { host: "osquest.test", "content-type": "application/json", ...headers },
    body,
  });
}

describe("validateSameOriginJsonMutation", () => {
  const base = {
    method: "POST",
    requestUrl: "https://osquest.test/api/test",
    siteUrl: SITE_URL,
    origin: "https://osquest.test",
    host: "osquest.test",
    secFetchSite: "same-origin",
    contentType: "application/json",
  };

  it("accepts a canonical same-origin JSON POST", () => {
    expect(validateSameOriginJsonMutation(base)).toEqual({ ok: true });
    expect(
      validateSameOriginJsonMutation({
        ...base,
        contentType: "Application/JSON; charset=utf-8",
        secFetchSite: null,
      }),
    ).toEqual({ ok: true });
  });

  it("rejects non-POST methods", () => {
    for (const method of ["GET", "PUT", "PATCH", "DELETE", "HEAD"]) {
      expect(validateSameOriginJsonMutation({ ...base, method })).toMatchObject({
        ok: false,
        status: 405,
        error: "method_not_allowed",
      });
    }
  });

  it("requires an application/json media type", () => {
    for (const contentType of [
      null,
      "",
      "text/plain",
      "application/x-www-form-urlencoded",
      "multipart/form-data",
      "application/json-patch+json",
    ]) {
      expect(validateSameOriginJsonMutation({ ...base, contentType })).toMatchObject({
        ok: false,
        status: 415,
        error: "invalid_content_type",
      });
    }
  });

  it("rejects missing, null, malformed or cross-site origins", () => {
    for (const origin of [
      null,
      "",
      "null",
      "NOT A URL",
      "https://osquest.test/",
      "https://osquest.test/path",
      "https://user:pass@osquest.test",
      "https://osquest.evil.test",
      "javascript:alert(1)",
      "http://osquest.test",
    ]) {
      expect(validateSameOriginJsonMutation({ ...base, origin })).toMatchObject({
        ok: false,
        status: 403,
        error: "invalid_origin",
      });
    }
  });

  it("requires Origin to match the Host header", () => {
    expect(validateSameOriginJsonMutation({ ...base, host: null })).toMatchObject({
      ok: false,
      error: "invalid_origin",
    });
    expect(validateSameOriginJsonMutation({ ...base, host: "other.test" })).toMatchObject({
      ok: false,
      error: "invalid_origin",
    });
  });

  it("rejects cross-site fetch metadata and mismatched request/site origins", () => {
    for (const secFetchSite of ["cross-site", "same-site", "none", "other"]) {
      expect(validateSameOriginJsonMutation({ ...base, secFetchSite })).toMatchObject({
        ok: false,
        status: 403,
        error: "cross_site_request",
      });
    }
    expect(
      validateSameOriginJsonMutation({
        ...base,
        requestUrl: "https://other.test/api/test",
        siteUrl: "https://site.test",
      }),
    ).toMatchObject({ ok: false, error: "invalid_origin" });
    expect(
      validateSameOriginJsonMutation({
        ...base,
        origin: null,
        requestUrl: "not-a-url",
      }),
    ).toMatchObject({ ok: false, error: "invalid_origin" });
  });

  it("allows the canonical SITE_URL origin when a proxy rewrites the request URL", () => {
    expect(
      validateSameOriginJsonMutation({
        ...base,
        requestUrl: "http://internal:3000/api/test",
        siteUrl: SITE_URL,
      }),
    ).toEqual({ ok: true });
  });
});

describe("readBoundedJsonBody", () => {
  it("parses valid JSON including unicode payloads and returns the raw value", async () => {
    const payload = {
      note: "héllo 世界 🚀 \u2028\u2029 \u0000",
      confirm: "DELETE",
      nested: { list: [1, null, true, "λ"] },
    };
    const result = await readBoundedJsonBody(postRequest(JSON.stringify(payload)));
    expect(result).toEqual({ ok: true, value: payload });
  });

  it("rejects malformed JSON and empty bodies with 400", async () => {
    for (const body of ["", "{", '{"a":}', "undefined", "NaN"]) {
      expect(await readBoundedJsonBody(postRequest(body))).toEqual({
        ok: false,
        status: 400,
        error: "invalid_json",
      });
    }
  });

  it("rejects declared Content-Length over the limit before reading the body", async () => {
    const result = await readBoundedJsonBody(
      postRequest("{}", { "content-length": String(DEFAULT_MAX_JSON_BODY_BYTES + 1) }),
    );
    expect(result).toEqual({ ok: false, status: 413, error: "payload_too_large" });
  });

  it("measures actual UTF-8 bytes rather than character count", async () => {
    // Each rocket is 4 UTF-8 bytes; quotes/braces/keys add 8 more, so the JSON
    // body is 16 bytes but only 8 JS characters.
    const body = JSON.stringify({ a: "🚀🚀" });
    expect(body.length).toBeLessThan(16);
    expect(new TextEncoder().encode(body).byteLength).toBe(16);
    expect(await readBoundedJsonBody(postRequest(body), 15)).toEqual({
      ok: false,
      status: 413,
      error: "payload_too_large",
    });
    expect(await readBoundedJsonBody(postRequest(body), 16)).toEqual({
      ok: true,
      value: { a: "🚀🚀" },
    });
  });

  it("accepts a body exactly at the limit and rejects one byte over", async () => {
    const exact = JSON.stringify({ a: "x".repeat(20) });
    const size = new TextEncoder().encode(exact).byteLength;
    expect(await readBoundedJsonBody(postRequest(exact), size)).toMatchObject({ ok: true });
    expect(await readBoundedJsonBody(postRequest(exact), size - 1)).toEqual({
      ok: false,
      status: 413,
      error: "payload_too_large",
    });
  });
});

describe("boundary responses", () => {
  it("returns no-store JSON errors with optional extra headers", async () => {
    const response = jsonErrorResponse(400, "invalid_body", {
      extraHeaders: { "x-custom": "1" },
      body: { ok: false, error: "invalid_body", fields: ["confirm"] },
    });
    expect(response.status).toBe(400);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("content-type")).toBe("application/json");
    expect(response.headers.get("x-custom")).toBe("1");
    expect(await response.json()).toEqual({
      ok: false,
      error: "invalid_body",
      fields: ["confirm"],
    });
  });

  it("returns 429 with a rounded-up Retry-After of at least one second", async () => {
    const response = rateLimitedResponse(1.2);
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("2");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ ok: false, error: "rate_limited" });
    expect(rateLimitedResponse(0).headers.get("retry-after")).toBe("1");
  });
});
