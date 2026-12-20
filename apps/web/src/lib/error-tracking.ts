import { randomBytes } from "node:crypto";
import { buildSentryEnvelopeRequest, parseSentryDsn, summarizeError } from "@osquest/core";
import { createWebLogger, type WebLogger } from "./logger";

/**
 * Minimal Sentry-compatible error reporter for the Next.js server. Events are
 * built by the pure helper in `@osquest/core` (scrubbed exception + scrubbed
 * context only) and posted as a Sentry envelope. Reporting is best-effort: a
 * missing/invalid DSN disables network calls and a failed POST is logged
 * without throwing. No request headers, cookies, bodies, IPs or identities are
 * ever included.
 */

export interface WebErrorReporterOptions {
  readonly dsn?: string | null;
  readonly service?: string;
  readonly environment?: string | null;
  readonly release?: string | null;
  readonly fetchFn?: typeof fetch;
  readonly now?: () => Date;
  readonly generateEventId?: () => string;
  readonly logger?: WebLogger;
}

export interface WebErrorReporter {
  captureError(error: unknown, context?: Readonly<Record<string, unknown>>): Promise<void>;
}

const REPORT_TIMEOUT_MS = 5_000;

export function createWebErrorReporter(options: WebErrorReporterOptions = {}): WebErrorReporter {
  const dsn = options.dsn ?? null;
  const target = parseSentryDsn(dsn);
  const service = options.service ?? "osquest-web";
  const environment = options.environment ?? null;
  const release = options.release ?? null;
  const fetchFn = options.fetchFn ?? ((input, init) => fetch(input, init));
  const now = options.now ?? (() => new Date());
  const generateEventId = options.generateEventId ?? (() => randomBytes(16).toString("hex"));
  const logger = options.logger ?? createWebLogger({ service });

  return {
    async captureError(error, context = {}) {
      const summary = summarizeError(error);
      try {
        logger.error("unhandled error", {
          errorType: summary.type,
          ...(summary.digest !== null ? { digest: summary.digest } : {}),
          ...context,
        });
      } catch {
        // best-effort logging
      }

      if (target === null || dsn === null) return;

      const request = buildSentryEnvelopeRequest({
        dsn,
        eventId: generateEventId(),
        timestamp: now().toISOString(),
        service,
        environment,
        release,
        error,
        context,
      });
      if (request === null) return;

      try {
        await fetchFn(request.url, {
          method: "POST",
          headers: request.headers,
          body: request.body,
          signal: AbortSignal.timeout(REPORT_TIMEOUT_MS),
        });
      } catch (reportError) {
        try {
          const failure = summarizeError(reportError);
          logger.warn("error report failed", {
            errorType: failure.type,
            eventId: request.eventId,
          });
        } catch {
          // never let reporting break the request path
        }
      }
    },
  };
}
