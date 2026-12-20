import { scrubPiiText } from "@osquest/core";
import type { Instrumentation } from "next";

/**
 * Server startup validation + Next.js server error reporting.
 *
 * `onRequestError` logs a scrubbed structured event and, when `SENTRY_DSN` is
 * configured, sends a scrubbed Sentry envelope. Request headers, cookies,
 * bodies and identities are never forwarded; the path is stripped of its query
 * string before logging.
 */
export async function register(): Promise<void> {
  // NEXT_RUNTIME is framework-provided; it is not application configuration.
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { loadWebEnv } = await import("@osquest/config");
    loadWebEnv();
  }
}

function safeRequestPath(path: string): string {
  const withoutQuery = path.split(/[?#]/, 1)[0] ?? "/";
  return scrubPiiText(withoutQuery, 512);
}

export const onRequestError: Instrumentation.onRequestError = async (error, request, context) => {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;

  const { loadWebEnv } = await import("@osquest/config");
  const { createWebErrorReporter } = await import("@/lib/error-tracking");
  const { createWebLogger } = await import("@/lib/logger");

  let env: ReturnType<typeof loadWebEnv> | null = null;
  try {
    env = loadWebEnv();
  } catch {
    // Startup validation already failed elsewhere; still log the error below.
  }
  const logger = createWebLogger({
    level: env?.LOG_LEVEL ?? "info",
    service: "osquest-web",
  });
  const reporter = createWebErrorReporter({
    ...(env?.SENTRY_DSN !== undefined ? { dsn: env.SENTRY_DSN } : {}),
    ...(env?.NODE_ENV !== undefined ? { environment: env.NODE_ENV } : {}),
    service: "osquest-web",
    logger,
  });
  await reporter.captureError(error, {
    method: request.method,
    path: safeRequestPath(request.path),
    routerKind: context.routerKind,
    routePath: context.routePath,
    routeType: context.routeType,
    ...(context.renderSource !== undefined ? { renderSource: context.renderSource } : {}),
  });
};
