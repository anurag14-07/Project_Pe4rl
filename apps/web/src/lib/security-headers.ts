import { scrubPiiText } from "@osquest/core";

/**
 * Pure security header construction used by `apps/web/src/proxy.ts`.
 * Kept free of Next.js imports so the exact CSP and header values can be
 * unit-tested without starting a server.
 */

export const SECURITY_HEADER_NAMES = [
  "Content-Security-Policy",
  "Strict-Transport-Security",
  "X-Content-Type-Options",
  "Referrer-Policy",
  "X-Frame-Options",
  "Permissions-Policy",
] as const;

export interface CspOptions {
  readonly nonce: string;
  readonly isDev?: boolean;
  readonly isSecure?: boolean;
}

const NONCE_PATTERN = /^[A-Za-z0-9+/=_-]{16,128}$/;

export function isValidNonce(nonce: string): boolean {
  return NONCE_PATTERN.test(nonce);
}

/**
 * Builds the CSP. Production allows scripts and styles only with the
 * per-request nonce (Next.js propagates nonces to its own inline scripts and
 * styles), images only from self/data/blob/GitHub avatars, and no frames or
 * objects. Development additionally allows eval/websockets for HMR and HTTPS
 * images for seeded example avatars.
 */
export function buildContentSecurityPolicy(options: CspOptions): string {
  if (!isValidNonce(options.nonce)) {
    throw new Error("invalid CSP nonce");
  }
  const isDev = options.isDev ?? false;
  const isSecure = options.isSecure ?? false;
  const directives = [
    "default-src 'self'",
    `script-src 'self' 'nonce-${options.nonce}' 'strict-dynamic'${isDev ? " 'unsafe-eval'" : ""}`,
    `style-src 'self' 'nonce-${options.nonce}'`,
    `img-src 'self' data: blob: https://avatars.githubusercontent.com https://*.githubusercontent.com${isDev ? " https:" : ""}`,
    `connect-src 'self'${isDev ? " ws: wss:" : ""}`,
    "font-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    ...(isSecure ? ["upgrade-insecure-requests"] : []),
  ];
  return directives.join("; ");
}

export interface SecurityHeaderOptions extends CspOptions {}

/**
 * Full response header set. HSTS and `upgrade-insecure-requests` are emitted
 * only for HTTPS requests so local HTTP development and Playwright runs on
 * localhost keep working; the other headers apply everywhere.
 */
export function buildSecurityHeaders(options: SecurityHeaderOptions): Record<string, string> {
  const headers: Record<string, string> = {
    "Content-Security-Policy": buildContentSecurityPolicy(options),
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    "X-Frame-Options": "DENY",
    "Permissions-Policy": "camera=(), geolocation=(), microphone=(), payment=(), usb=()",
  };
  if (options.isSecure === true) {
    headers["Strict-Transport-Security"] = "max-age=31536000; includeSubDomains";
  }
  return headers;
}

/** True only when a site URL uses HTTPS (used for secure-cookie decisions). */
export function siteUrlUsesHttps(siteUrl: string): boolean {
  try {
    return new URL(siteUrl).protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * Produces sanitized structured fields for the proxy's request-start log.
 * Query strings, headers, cookies, bodies and IPs are intentionally excluded;
 * only method and the bounded, scrubbed path are recorded.
 */
export type RequestLogFields = {
  readonly requestId: string;
  readonly method: string;
  readonly path: string;
};

export function requestLogFields(input: {
  readonly requestId: string;
  readonly method: string;
  readonly path: string;
}): RequestLogFields {
  const method = input.method.toUpperCase().slice(0, 16);
  return {
    requestId: input.requestId.slice(0, 64),
    method: /^[A-Z]+$/.test(method) ? method : "UNKNOWN",
    path: scrubPiiText(input.path, 512),
  };
}
