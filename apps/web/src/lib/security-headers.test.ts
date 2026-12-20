import { describe, expect, it } from "vitest";
import {
  buildContentSecurityPolicy,
  buildSecurityHeaders,
  isValidNonce,
  requestLogFields,
  SECURITY_HEADER_NAMES,
  siteUrlUsesHttps,
} from "./security-headers";

const NONCE = "dGhpcy1pcy1hLXRlc3Qtbm9uY2U=";

describe("security headers helpers", () => {
  it("validates base64 CSP nonces", () => {
    expect(isValidNonce(NONCE)).toBe(true);
    expect(isValidNonce("a".repeat(16))).toBe(true);
    expect(isValidNonce("short")).toBe(false);
    expect(isValidNonce("contains space and is long enough")).toBe(false);
    expect(isValidNonce("")).toBe(false);
  });

  it("builds a strict production CSP with the request nonce and GitHub avatars", () => {
    const csp = buildContentSecurityPolicy({ nonce: NONCE, isDev: false, isSecure: true });
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain(`script-src 'self' 'nonce-${NONCE}' 'strict-dynamic'`);
    expect(csp).not.toContain("unsafe-eval");
    expect(csp).not.toContain("unsafe-inline");
    expect(csp).toContain(`style-src 'self' 'nonce-${NONCE}'`);
    expect(csp).toContain(
      "img-src 'self' data: blob: https://avatars.githubusercontent.com https://*.githubusercontent.com",
    );
    expect(csp).toContain("connect-src 'self'");
    expect(csp).not.toContain(" ws:");
    expect(csp).toContain("font-src 'self'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("base-uri 'self'");
    expect(csp).toContain("form-action 'self'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("upgrade-insecure-requests");
  });

  it("relaxes dev-only HMR needs without adding unsafe-inline", () => {
    const csp = buildContentSecurityPolicy({ nonce: NONCE, isDev: true, isSecure: false });
    expect(csp).toContain("'unsafe-eval'");
    expect(csp).toContain("connect-src 'self' ws: wss:");
    expect(csp).toMatch(/img-src[^;]* https:/);
    expect(csp).not.toContain("upgrade-insecure-requests");
    expect(csp).not.toContain("unsafe-inline");
  });

  it("rejects an invalid nonce instead of emitting a malformed CSP", () => {
    expect(() => buildContentSecurityPolicy({ nonce: "bad nonce" })).toThrow("invalid CSP nonce");
  });

  it("emits all security headers and adds HSTS only for HTTPS", () => {
    const httpsHeaders = buildSecurityHeaders({
      nonce: NONCE,
      isDev: false,
      isSecure: true,
    });
    for (const name of SECURITY_HEADER_NAMES) {
      expect(httpsHeaders[name], name).toBeTruthy();
    }
    expect(httpsHeaders["Strict-Transport-Security"]).toBe("max-age=31536000; includeSubDomains");
    expect(httpsHeaders["X-Content-Type-Options"]).toBe("nosniff");
    expect(httpsHeaders["Referrer-Policy"]).toBe("strict-origin-when-cross-origin");
    expect(httpsHeaders["X-Frame-Options"]).toBe("DENY");
    expect(httpsHeaders["Permissions-Policy"]).toContain("camera=()");
    expect(httpsHeaders["Permissions-Policy"]).toContain("microphone=()");

    const httpHeaders = buildSecurityHeaders({
      nonce: NONCE,
      isDev: false,
      isSecure: false,
    });
    expect(httpHeaders["Strict-Transport-Security"]).toBeUndefined();
    expect(httpHeaders["Content-Security-Policy"]).not.toContain("upgrade-insecure-requests");
  });

  it("detects HTTPS site URLs safely", () => {
    expect(siteUrlUsesHttps("https://osquest.example")).toBe(true);
    expect(siteUrlUsesHttps("http://localhost:3000")).toBe(false);
    expect(siteUrlUsesHttps("not a url")).toBe(false);
  });

  it("builds minimal scrubbed request-start log fields", () => {
    expect(
      requestLogFields({
        requestId: "req-123",
        method: "get",
        path: "/repos/owner/name?email=user@example.com&token=secret",
      }),
    ).toEqual({
      requestId: "req-123",
      method: "GET",
      path: "/repos/owner/name?email=[redacted-email]&token=secret",
    });
    expect(requestLogFields({ requestId: "r", method: "g@t", path: "/x" }).method).toBe("UNKNOWN");
    const bounded = requestLogFields({
      requestId: "r",
      method: "GET",
      path: "/x".repeat(1000),
    });
    expect(bounded.path.length).toBeLessThanOrEqual(512);
  });
});
