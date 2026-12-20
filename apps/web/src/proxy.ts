import { randomBytes, randomUUID } from "node:crypto";
import { type NextRequest, NextResponse } from "next/server";
import { createWebLogger } from "@/lib/logger";
import { buildSecurityHeaders, requestLogFields } from "@/lib/security-headers";

/**
 * Next.js 16 Proxy (formerly middleware), runs in the Node.js runtime before
 * every page request. It:
 * - generates a fresh CSP nonce and request ID for the request,
 * - attaches the nonce/CSP to request headers so Next can nonce its own
 *   framework scripts and our inline JSON-LD,
 * - sets the full security header set on the response (HSTS only on HTTPS),
 * - logs a minimal request-start line with request ID, method and path only.
 *
 * Response status and duration are recorded by the hosting platform's access
 * logs, never by this application log. No headers, cookies, bodies, query
 * strings, IP addresses or emails are logged.
 */

const REQUEST_ID_HEADER = "x-request-id";
const NONCE_HEADER = "x-nonce";

const requestLogger = createWebLogger({ service: "osquest-web", level: "info" });

function isSecureRequest(request: NextRequest): boolean {
  const forwardedProto = request.headers
    .get("x-forwarded-proto")
    ?.split(",")[0]
    ?.trim()
    .toLowerCase();
  return request.nextUrl.protocol === "https:" || forwardedProto === "https";
}

export function proxy(request: NextRequest): NextResponse {
  const nonce = randomBytes(18).toString("base64");
  const requestId = randomUUID();
  const isSecure = isSecureRequest(request);
  // NODE_ENV is framework-provided by Next.js, not application configuration.
  const isDev = process.env.NODE_ENV === "development";
  const securityHeaders = buildSecurityHeaders({ nonce, isDev, isSecure });

  const requestHeaders = new Headers(request.headers);
  requestHeaders.set(NONCE_HEADER, nonce);
  requestHeaders.set(REQUEST_ID_HEADER, requestId);
  requestHeaders.set("Content-Security-Policy", securityHeaders["Content-Security-Policy"] ?? "");

  requestLogger.info(
    "request",
    requestLogFields({
      requestId,
      method: request.method,
      path: request.nextUrl.pathname,
    }),
  );

  const response = NextResponse.next({ request: { headers: requestHeaders } });
  response.headers.set(REQUEST_ID_HEADER, requestId);
  for (const [name, value] of Object.entries(securityHeaders)) {
    response.headers.set(name, value);
  }
  return response;
}

export const config = {
  matcher: [
    {
      // Match page/content requests only: API routes set their own no-store
      // JSON headers, and static assets/image optimization need no nonce.
      source: "/((?!api|_next/static|_next/image|favicon.ico).*)",
      missing: [
        { type: "header", key: "next-router-prefetch" },
        { type: "header", key: "purpose", value: "prefetch" },
      ],
    },
  ],
};
