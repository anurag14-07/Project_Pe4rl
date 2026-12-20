import type { WebEnv } from "@osquest/config";
import { sanitizeLogFields, scrubPiiText } from "@osquest/core";

/**
 * Structured JSON logging for the Next.js server. Every field bag is scrubbed
 * with the pure helpers in `@osquest/core` (sensitive keys redacted, emails,
 * IPs, tokens and connection strings removed) before it reaches stdout.
 * Logging must never break a request, so serialization and sink failures are
 * swallowed.
 */

export type WebLogLevel = WebEnv["LOG_LEVEL"];
export type WebEntryLevel = "debug" | "info" | "warn" | "error";

export interface WebLogSink {
  debug(line: string): void;
  info(line: string): void;
  warn(line: string): void;
  error(line: string): void;
}

export interface WebLoggerOptions {
  readonly level?: WebLogLevel;
  readonly sink?: WebLogSink;
  readonly service?: string;
  readonly now?: () => Date;
  readonly baseFields?: Readonly<Record<string, unknown>>;
}

export interface WebLogger {
  debug(message: string, fields?: Readonly<Record<string, unknown>>): void;
  info(message: string, fields?: Readonly<Record<string, unknown>>): void;
  warn(message: string, fields?: Readonly<Record<string, unknown>>): void;
  error(message: string, fields?: Readonly<Record<string, unknown>>): void;
  child(fields: Readonly<Record<string, unknown>>): WebLogger;
}

const LEVEL_THRESHOLDS: Readonly<Record<WebLogLevel, number>> = {
  trace: 10,
  debug: 20,
  info: 30,
  warn: 40,
  error: 50,
  fatal: 50,
  silent: Number.POSITIVE_INFINITY,
};

const ENTRY_WEIGHTS: Readonly<Record<WebEntryLevel, number>> = {
  debug: 20,
  info: 30,
  warn: 40,
  error: 50,
};

export function shouldLogWebLevel(configured: WebLogLevel, entry: WebEntryLevel): boolean {
  return ENTRY_WEIGHTS[entry] >= LEVEL_THRESHOLDS[configured];
}

const DEFAULT_SINK: WebLogSink = {
  debug: (line) => console.debug(line),
  info: (line) => console.info(line),
  warn: (line) => console.warn(line),
  error: (line) => console.error(line),
};

/**
 * Creates a JSON line logger. The default level is `info` so callers such as
 * the proxy do not depend on full env validation; request handlers that have
 * loaded `WebEnv` can pass `env.LOG_LEVEL`.
 */
export function createWebLogger(options: WebLoggerOptions = {}): WebLogger {
  const level = options.level ?? "info";
  const sink = options.sink ?? DEFAULT_SINK;
  const service = options.service ?? "osquest-web";
  const now = options.now ?? (() => new Date());
  const baseFields = options.baseFields ?? {};

  function emit(
    entry: WebEntryLevel,
    message: string,
    fields?: Readonly<Record<string, unknown>>,
  ): void {
    if (!shouldLogWebLevel(level, entry)) return;
    try {
      const sanitized = sanitizeLogFields({ ...baseFields, ...fields });
      const record: Record<string, unknown> = {
        ...sanitized,
        level: entry,
        time: now().toISOString(),
        service,
        msg: scrubPiiText(typeof message === "string" ? message : String(message), 4_000),
      };
      const line = JSON.stringify(record);
      sink[entry](line);
    } catch {
      // Logging is best-effort; a serialization or sink failure must not break
      // the request. Nothing is re-logged because it could contain PII.
    }
  }

  return {
    debug: (message, fields) => emit("debug", message, fields),
    info: (message, fields) => emit("info", message, fields),
    warn: (message, fields) => emit("warn", message, fields),
    error: (message, fields) => emit("error", message, fields),
    child: (fields) =>
      createWebLogger({ level, sink, service, now, baseFields: { ...baseFields, ...fields } }),
  };
}

const routeLogger = createWebLogger({ service: "osquest-web" });

/**
 * Structured replacement for ad-hoc route error logging. Records only the
 * route and the error's type name (never its message, request data or token),
 * so existing "something failed" logs stay PII-free and machine-readable.
 */
export function logRouteFailure(route: string, error?: unknown, event = "request_failed"): void {
  const errorType = error instanceof Error ? error.name : "UnknownError";
  routeLogger.error(event, { route, errorType });
}
