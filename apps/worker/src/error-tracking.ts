import { randomBytes } from "node:crypto";
import { buildSentryEnvelopeRequest, parseSentryDsn, summarizeError } from "@osquest/core";
import type { Logger } from "pino";

/**
 * Worker-side Sentry-compatible error reporter. The envelope is built by the
 * pure helper in `@osquest/core`; only scrubbed exception data and sanitized
 * job context (job name, correlation id, repo id) are included. Reporting is
 * best-effort and never throws into a job.
 */

export interface WorkerErrorReporterOptions {
  readonly dsn?: string | null;
  readonly service?: string;
  readonly environment?: string | null;
  readonly release?: string | null;
  readonly fetchFn?: typeof fetch;
  readonly now?: () => Date;
  readonly generateEventId?: () => string;
  readonly logger: Logger;
}

export interface WorkerErrorReporter {
  captureError(error: unknown, context?: Readonly<Record<string, unknown>>): Promise<void>;
}

const REPORT_TIMEOUT_MS = 5_000;

export function createWorkerErrorReporter(
  options: WorkerErrorReporterOptions,
): WorkerErrorReporter {
  const dsn = options.dsn ?? null;
  const target = parseSentryDsn(dsn);
  const service = options.service ?? "osquest-worker";
  const environment = options.environment ?? null;
  const release = options.release ?? null;
  const fetchFn = options.fetchFn ?? ((input, init) => fetch(input, init));
  const now = options.now ?? (() => new Date());
  const generateEventId = options.generateEventId ?? (() => randomBytes(16).toString("hex"));

  return {
    async captureError(error, context = {}) {
      const summary = summarizeError(error);
      try {
        options.logger.error(
          {
            err: error,
            errorType: summary.type,
            ...(summary.digest !== null ? { digest: summary.digest } : {}),
            ...context,
          },
          "unhandled error",
        );
      } catch {
        // logging is best-effort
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
          options.logger.warn(
            { errorType: failure.type, eventId: request.eventId },
            "error report failed",
          );
        } catch {
          // never let reporting break a job
        }
      }
    },
  };
}
