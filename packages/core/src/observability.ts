/**
 * Pure observability helpers shared by the web app and the worker:
 * PII/secret scrubbing for structured logs, safe error summaries and
 * dependency-free Sentry-compatible envelope construction.
 *
 * No I/O, no environment access and no randomness live here. Callers generate
 * event IDs and send the returned request with their runtime's fetch.
 */

const REDACTED = "[redacted]";
const MAX_STRING_LENGTH = 4_000;
const MAX_DEPTH = 6;
const MAX_ARRAY_ITEMS = 100;
const MAX_STACK_LENGTH = 6_000;

const SENSITIVE_KEY_FRAGMENTS = [
  "authorization",
  "cookie",
  "password",
  "passwd",
  "secret",
  "token",
  "apikey",
  "api_key",
  "api-key",
  "privatekey",
  "private_key",
  "private-key",
  "credential",
  "dsn",
  "session",
  "database_url",
  "connectionstring",
  "connection_string",
] as const;

function compact(value: string): string {
  return value
    .split("")
    .map((char) => (char.charCodeAt(0) < 32 ? " " : char))
    .join("");
}

/**
 * True when a structured log key is likely to carry credentials, session
 * material, IP addresses or email addresses. Non-sensitive preference flags
 * such as `profilePublic` are intentionally not treated as PII keys.
 */
export function isSensitiveLogKey(key: string): boolean {
  const normalized = key.toLowerCase();
  if (SENSITIVE_KEY_FRAGMENTS.some((fragment) => normalized.includes(fragment))) {
    return true;
  }
  if (
    normalized === "email" ||
    normalized === "mail" ||
    normalized === "recipient" ||
    normalized.endsWith("email") ||
    normalized.endsWith("emailaddress") ||
    normalized.endsWith("recipient") ||
    normalized.endsWith("recipientaddress") ||
    normalized.endsWith("ipaddress") ||
    normalized.endsWith("clientip") ||
    normalized.endsWith("remoteip") ||
    normalized === "ip" ||
    normalized === "x-forwarded-for" ||
    normalized === "x-real-ip" ||
    normalized.includes("forwarded-for")
  ) {
    return true;
  }
  return false;
}

/**
 * Removes common secrets and PII from free-form text before it is logged or
 * attached to an error report. Covers connection strings, credentialed URLs,
 * authorization values, GitHub/API keys, JWTs, email addresses and IPv4
 * addresses, and bounds the result to `maxLength` characters.
 */
export function scrubPiiText(raw: string, maxLength = MAX_STRING_LENGTH): string {
  let text = compact(raw);

  text = text.replace(/postgres(?:ql)?:\/\/[^\s"'`]+/gi, "[redacted-db-url]");
  text = text.replace(/\b([a-z][a-z0-9+.-]*:\/\/)[^\s/@"'<>]+@/gi, "$1[redacted]@");
  text = text.replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi, "$1 [redacted]");
  text = text.replace(/\b(?:gh[pousr]_[A-Za-z0-9_]{6,}|github_pat_[A-Za-z0-9_]{6,})\b/g, REDACTED);
  text = text.replace(/\b(?:sk|re)_[A-Za-z0-9_-]{6,}\b/g, REDACTED);
  text = text.replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, "[redacted-jwt]");
  text = text.replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, "[redacted-email]");
  text = text.replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, "[redacted-ip]");

  if (maxLength > 0 && text.length > maxLength) {
    const suffix = "...[truncated]";
    text = `${text.slice(0, Math.max(0, maxLength - suffix.length))}${suffix}`;
  }
  return text;
}

export interface SafeErrorSummary {
  readonly type: string;
  readonly message: string;
  readonly stack: string | null;
  readonly digest: string | null;
  readonly cause: SafeErrorSummary | null;
}

function errorProperty(error: unknown, key: string): unknown {
  if (typeof error !== "object" || error === null) return undefined;
  try {
    return (error as Record<string, unknown>)[key];
  } catch {
    return undefined;
  }
}

function summarizeErrorDepth(
  error: unknown,
  includeStack: boolean,
  depth: number,
): SafeErrorSummary {
  const nameValue = errorProperty(error, "name");
  const messageValue = errorProperty(error, "message");
  const stackValue = errorProperty(error, "stack");
  const digestValue = errorProperty(error, "digest");
  const causeValue = errorProperty(error, "cause");

  const isErrorLike =
    error instanceof Error ||
    (typeof error === "object" && error !== null && typeof messageValue === "string");

  const type = scrubPiiText(
    isErrorLike && typeof nameValue === "string" && nameValue.length > 0
      ? nameValue
      : isErrorLike
        ? "Error"
        : "NonError",
    200,
  );
  const rawMessage = isErrorLike
    ? typeof messageValue === "string"
      ? messageValue
      : ""
    : typeof error === "string"
      ? error
      : error === null || error === undefined
        ? ""
        : String(error);
  const message = scrubPiiText(rawMessage.length > 0 ? rawMessage : type, MAX_STRING_LENGTH);
  const stack =
    includeStack && typeof stackValue === "string" && stackValue.length > 0
      ? scrubPiiText(stackValue, MAX_STACK_LENGTH)
      : null;
  const digest =
    typeof digestValue === "string" || typeof digestValue === "number"
      ? scrubPiiText(String(digestValue), 200)
      : null;
  const cause =
    depth < 2 && causeValue !== undefined && causeValue !== null
      ? summarizeErrorDepth(causeValue, includeStack, depth + 1)
      : null;

  return { type, message, stack, digest, cause };
}

/** Safe, scrubbed error shape for logs and error-tracking events. */
export function summarizeError(
  error: unknown,
  options: { readonly includeStack?: boolean } = {},
): SafeErrorSummary {
  return summarizeErrorDepth(error, options.includeStack ?? false, 0);
}

function sanitizeValue(value: unknown, depth: number, seen: WeakSet<object>): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === "string") return scrubPiiText(value);
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "function" || typeof value === "symbol") return "[unrepresentable]";
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? "[invalid-date]" : value.toISOString();
  }
  if (typeof value !== "object") return scrubPiiText(String(value));

  if (seen.has(value)) return "[circular]";
  if (depth >= MAX_DEPTH) return "[max-depth]";
  seen.add(value);

  if (value instanceof Error) {
    const summary = summarizeError(value, { includeStack: true });
    return {
      type: summary.type,
      message: summary.message,
      ...(summary.stack !== null ? { stack: summary.stack } : {}),
      ...(summary.digest !== null ? { digest: summary.digest } : {}),
      ...(summary.cause !== null ? { cause: summary.cause } : {}),
    };
  }

  if (Array.isArray(value)) {
    const items = value
      .slice(0, MAX_ARRAY_ITEMS)
      .map((item) => sanitizeValue(item, depth + 1, seen));
    if (value.length > MAX_ARRAY_ITEMS) items.push("[truncated]");
    return items;
  }

  const output: Record<string, unknown> = {};
  let keys: string[];
  try {
    keys = Object.keys(value);
  } catch {
    return "[unreadable]";
  }
  for (const key of keys) {
    if (isSensitiveLogKey(key)) {
      output[key] = REDACTED;
      continue;
    }
    let child: unknown;
    try {
      child = (value as Record<string, unknown>)[key];
    } catch {
      output[key] = "[unreadable]";
      continue;
    }
    const sanitized = sanitizeValue(child, depth + 1, seen);
    if (sanitized !== undefined) output[key] = sanitized;
  }
  return output;
}

/** Recursively scrubs keys and string values of a structured log field bag. */
export function sanitizeLogFields(
  fields: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const sanitized = sanitizeValue(fields, 0, new WeakSet<object>());
  if (sanitized === null || typeof sanitized !== "object" || Array.isArray(sanitized)) {
    return {};
  }
  return sanitized as Record<string, unknown>;
}

export interface SentryTarget {
  readonly endpoint: string;
  readonly publicKey: string;
}

/**
 * Parses a Sentry DSN into its envelope endpoint and public key. Returns null
 * for malformed or non-http(s) values; invalid DSNs must never be logged.
 */
export function parseSentryDsn(dsn: string | null | undefined): SentryTarget | null {
  if (typeof dsn !== "string") return null;
  const trimmed = dsn.trim();
  if (trimmed.length === 0 || trimmed.length > 2_048) return null;

  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  if (url.username.length === 0 || url.password.length > 0) return null;
  if (url.search.length > 0 || url.hash.length > 0) return null;

  const segments = url.pathname.split("/").filter((segment) => segment.length > 0);
  const projectId = segments.at(-1);
  if (projectId === undefined || !/^\d+$/.test(projectId)) return null;

  let publicKey: string;
  try {
    publicKey = decodeURIComponent(url.username);
  } catch {
    return null;
  }
  if (publicKey.length === 0 || publicKey.length > 256) return null;

  const prefix = segments.slice(0, -1).join("/");
  const endpoint = `${url.origin}${prefix.length > 0 ? `/${prefix}` : ""}/api/${projectId}/envelope/`;
  return Object.freeze({ endpoint, publicKey });
}

export interface SentryEnvelopeInput {
  readonly dsn: string;
  /** 32 lowercase hex characters generated by the caller. */
  readonly eventId: string;
  /** ISO-8601 timestamp generated by the caller. */
  readonly timestamp: string;
  readonly service: string;
  readonly environment?: string | null;
  readonly release?: string | null;
  readonly error: unknown;
  readonly context?: Readonly<Record<string, unknown>>;
}

export interface SentryEnvelopeRequest {
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
  readonly eventId: string;
}

/**
 * Builds a single Sentry envelope request (event item) with no dependency on
 * the Sentry SDK. Returns null when the DSN or envelope identifiers are invalid.
 * The event contains only scrubbed exception data and scrubbed context; it
 * never includes request headers, cookies, bodies, user identities or IPs.
 */
export function buildSentryEnvelopeRequest(
  input: SentryEnvelopeInput,
): SentryEnvelopeRequest | null {
  const target = parseSentryDsn(input.dsn);
  if (target === null) return null;
  if (!/^[0-9a-f]{32}$/.test(input.eventId)) return null;

  const occurredAtMs = Date.parse(input.timestamp);
  if (Number.isNaN(occurredAtMs)) return null;

  const service = scrubPiiText(input.service.trim(), 100);
  if (service.trim().length === 0) return null;

  const summary = summarizeError(input.error, { includeStack: true });
  const tags: Record<string, string> = { service };
  if (summary.digest !== null) tags.digest = summary.digest;

  const extra = sanitizeLogFields(input.context ?? {});
  if (summary.stack !== null) extra.errorStack = summary.stack;

  const event: Record<string, unknown> = {
    event_id: input.eventId,
    timestamp: Math.floor(occurredAtMs / 1_000),
    platform: "javascript",
    level: "error",
    logger: service,
    tags,
    exception: {
      values: [{ type: summary.type, value: summary.message }],
    },
    extra,
  };
  if (typeof input.environment === "string" && input.environment.trim().length > 0) {
    event.environment = scrubPiiText(input.environment.trim(), 64);
  }
  if (typeof input.release === "string" && input.release.trim().length > 0) {
    event.release = scrubPiiText(input.release.trim(), 128);
  }

  const envelopeHeader = JSON.stringify({
    event_id: input.eventId,
    sent_at: new Date(occurredAtMs).toISOString(),
  });
  const itemHeader = JSON.stringify({ type: "event", content_type: "application/json" });
  const body = `${envelopeHeader}\n${itemHeader}\n${JSON.stringify(event)}\n`;

  return Object.freeze({
    url: target.endpoint,
    headers: Object.freeze({
      "content-type": "application/x-sentry-envelope",
      "x-sentry-auth": `Sentry sentry_version=7, sentry_client=osquest/2.0, sentry_key=${target.publicKey}`,
    }),
    body,
    eventId: input.eventId,
  });
}
