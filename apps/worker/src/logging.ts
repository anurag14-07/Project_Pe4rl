import { sanitizeLogFields, scrubPiiText } from "@osquest/core";
import pino, { type DestinationStream, type LogFn, type Logger } from "pino";

/**
 * Worker logger factory with defense-in-depth PII/secret scrubbing:
 * - pino `redact` covers common credential paths,
 * - `formatters.log`/`bindings` recursively scrub structured fields,
 * - `hooks.logMethod` scrubs free-form message strings.
 *
 * Jobs keep their existing `ctx.logger.child({ job, correlationId })` shape.
 */

const REDACT_PATHS = [
  "req.headers.authorization",
  "req.headers.cookie",
  "headers.authorization",
  "headers.cookie",
  "authorization",
  "cookie",
  "access_token",
  "refresh_token",
  "id_token",
  "token",
  "password",
  "secret",
  "apiKey",
  "api_key",
  "email",
  "recipient",
  "databaseUrl",
  "database_url",
  "dsn",
];

export interface WorkerLoggerOptions {
  readonly destination?: DestinationStream;
  readonly base?: Readonly<Record<string, unknown>>;
}

export function createWorkerLogger(level: string, options: WorkerLoggerOptions = {}): Logger {
  const loggerOptions: pino.LoggerOptions = {
    level,
    base: { service: "osquest-worker", ...options.base },
    redact: { paths: REDACT_PATHS, censor: "[redacted]" },
    formatters: {
      log(object: Record<string, unknown>): Record<string, unknown> {
        return sanitizeLogFields(object);
      },
      bindings(bindings: Record<string, unknown>): Record<string, unknown> {
        return sanitizeLogFields(bindings);
      },
    },
    hooks: {
      logMethod(this: Logger, args: unknown[], method: LogFn): void {
        const sanitized = args.map((arg) =>
          typeof arg === "string" ? scrubPiiText(arg, 4_000) : arg,
        );
        method.apply(this, sanitized as Parameters<LogFn>);
      },
    },
  };
  return options.destination === undefined
    ? pino(loggerOptions)
    : pino(loggerOptions, options.destination);
}
