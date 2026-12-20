import { describe, expect, it } from "vitest";
import {
  buildSentryEnvelopeRequest,
  isSensitiveLogKey,
  parseSentryDsn,
  sanitizeLogFields,
  scrubPiiText,
  summarizeError,
} from "./observability";

describe("isSensitiveLogKey", () => {
  it.each([
    ["authorization", true],
    ["Authorization", true],
    ["cookie", true],
    ["set-cookie", true],
    ["password", true],
    ["passwd", true],
    ["secret", true],
    ["access_token", true],
    ["token", true],
    ["apiKey", true],
    ["api_key", true],
    ["api-key", true],
    ["privateKey", true],
    ["private_key", true],
    ["credential", true],
    ["dsn", true],
    ["session", true],
    ["sessionId", true],
    ["database_url", true],
    ["connectionString", true],
    ["email", true],
    ["userEmail", true],
    ["emailAddress", true],
    ["recipient", true],
    ["recipientAddress", true],
    ["ip", true],
    ["clientIp", true],
    ["remoteIp", true],
    ["ipAddress", true],
    ["x-forwarded-for", true],
    ["x-real-ip", true],
    ["emailNotifications", false],
    ["requestId", false],
    ["method", false],
    ["path", false],
    ["jobName", false],
    ["status", false],
    ["count", false],
  ])("treats %s as sensitive=%s", (key, expected) => {
    expect(isSensitiveLogKey(key)).toBe(expected);
  });
});

describe("scrubPiiText", () => {
  it.each([
    ["postgresql://user:pass@db.example.com:5432/osquest_db", "[redacted-db-url]", "postgresql://"],
    ["postgres://localhost:5432/dev", "[redacted-db-url]", "localhost"],
    ["https://user:secret@example.com/path", "https://[redacted]@example.com/path", "secret"],
    ["Bearer abc.def-123", "Bearer [redacted]", "abc.def-123"],
    ["Basic dXNlcjpwYXNz", "Basic [redacted]", "dXNlcjpwYXNz"],
    ["ghp_1234567890abcdef", "[redacted]", "ghp_123"],
    ["gho_abcdef123456", "[redacted]", "gho_abcdef"],
    ["ghs_abcdef123456", "[redacted]", "ghs_abcdef"],
    ["ghu_abcdef123456", "[redacted]", "ghu_abcdef"],
    ["ghr_abcdef123456", "[redacted]", "ghr_abcdef"],
    ["github_pat_11ABCDEF0123456789", "[redacted]", "github_pat_11"],
    ["sk_live_abcdef123456", "[redacted]", "sk_live"],
    ["re_abcdef123456", "[redacted]", "re_abcdef"],
    [
      "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.signature_part",
      "[redacted-jwt]",
      "eyJhbGci",
    ],
    ["contact support@example.com now", "contact [redacted-email] now", "support@example.com"],
    ["ip 203.0.113.42 seen", "ip [redacted-ip] seen", "203.0.113.42"],
    ["plain text stays", "plain text stays", null],
  ])("scrubs %s", (raw, expected, secret) => {
    const scrubbed = scrubPiiText(raw);
    expect(scrubbed).toBe(expected);
    if (secret !== null) {
      expect(scrubbed).not.toContain(secret);
    }
  });

  it("strips control characters before logging", () => {
    expect(scrubPiiText("line1\r\nline2\tend")).toBe("line1  line2 end");
  });

  it("truncates to maxLength with a suffix", () => {
    const result = scrubPiiText("abcdefghijklmnopqrstuvwxyz", 20);
    expect(result.length).toBe(20);
    expect(result.endsWith("...[truncated]")).toBe(true);
  });

  it("handles empty and very large input", () => {
    expect(scrubPiiText("")).toBe("");
    const huge = "a".repeat(100_000);
    expect(scrubPiiText(huge).length).toBe(4_000);
  });
});

describe("summarizeError", () => {
  it("summarizes a plain error without a stack by default", () => {
    const summary = summarizeError(new TypeError("bad value user@example.com"));
    expect(summary.type).toBe("TypeError");
    expect(summary.message).toBe("bad value [redacted-email]");
    expect(summary.stack).toBeNull();
    expect(summary.digest).toBeNull();
    expect(summary.cause).toBeNull();
  });

  it("includes a scrubbed stack when requested", () => {
    const error = new Error("failed at token=ghp_1234567890abcdef");
    const summary = summarizeError(error, { includeStack: true });
    expect(summary.message).toContain("[redacted]");
    expect(summary.message).not.toContain("ghp_1234567890abcdef");
    expect(summary.stack).not.toBeNull();
    expect(summary.stack).not.toContain("ghp_1234567890abcdef");
  });

  it("summarizes non-error values safely", () => {
    expect(summarizeError("string failure x@y.co")).toEqual({
      type: "NonError",
      message: "string failure [redacted-email]",
      stack: null,
      digest: null,
      cause: null,
    });
    const objectSummary = summarizeError({ message: "custom", name: "CustomError" });
    expect(objectSummary.type).toBe("CustomError");
    expect(objectSummary.message).toBe("custom");
    expect(summarizeError(null).message).toBe("NonError");
  });

  it("reads digest values and nested causes up to two levels", () => {
    const root = Object.assign(new Error("root"), {
      digest: "NEXT_NOT_FOUND_123",
      cause: Object.assign(new Error("mid"), {
        cause: Object.assign(new Error("deep"), { cause: new Error("too-deep") }),
      }),
    });
    const summary = summarizeError(root);
    expect(summary.digest).toBe("NEXT_NOT_FOUND_123");
    expect(summary.cause?.message).toBe("mid");
    expect(summary.cause?.cause?.message).toBe("deep");
    expect(summary.cause?.cause?.cause).toBeNull();
  });

  it("handles hostile getters without throwing", () => {
    const hostile = {
      get message(): string {
        throw new Error("nope");
      },
    };
    const summary = summarizeError(hostile);
    expect(summary.type).toBe("NonError");
  });
});

describe("sanitizeLogFields", () => {
  it("redacts sensitive keys and scrubs nested values", () => {
    const result = sanitizeLogFields({
      requestId: "req-1",
      authorization: "Bearer ghp_1234567890abcdef",
      email: "someone@example.com",
      cookies: "session=abc",
      nested: {
        password: "hunter2",
        note: "contact a@b.co from 198.51.100.7",
        count: 3,
        ok: true,
      },
      list: ["ghp_1234567890abcdef", { secret: "s", label: "plain" }],
      big: 9007199254740993n,
      when: new Date("2026-01-02T03:04:05.000Z"),
      badDate: new Date(Number.NaN),
      fn: () => undefined,
    });

    expect(result.requestId).toBe("req-1");
    expect(result.authorization).toBe("[redacted]");
    expect(result.email).toBe("[redacted]");
    expect(result.cookies).toBe("[redacted]");
    expect(result.nested).toEqual({
      password: "[redacted]",
      note: "contact [redacted-email] from [redacted-ip]",
      count: 3,
      ok: true,
    });
    expect(result.list).toEqual(["[redacted]", { secret: "[redacted]", label: "plain" }]);
    expect(result.big).toBe("9007199254740993");
    expect(result.when).toBe("2026-01-02T03:04:05.000Z");
    expect(result.badDate).toBe("[invalid-date]");
    expect(result.fn).toBe("[unrepresentable]");
  });

  it("serializes errors with scrubbed summaries", () => {
    const result = sanitizeLogFields({
      err: new Error("failed mail a@b.co"),
    });
    const err = result.err as Record<string, unknown>;
    expect(err.type).toBe("Error");
    expect(err.message).toBe("failed mail [redacted-email]");
    expect(typeof err.stack).toBe("string");
    expect(String(err.stack)).not.toContain("a@b.co");
  });

  it("bounds deep objects, large arrays and circular references", () => {
    const circular: Record<string, unknown> = { name: "loop" };
    circular.self = circular;

    const deep: Record<string, unknown> = { value: "bottom" };
    let cursor = deep;
    for (let index = 0; index < 10; index += 1) {
      cursor.child = { value: `level-${index}` };
      cursor = cursor.child as Record<string, unknown>;
    }
    cursor.child = { value: "too-deep" };

    const result = sanitizeLogFields({
      circular,
      deep,
      many: Array.from({ length: 105 }, (_, index) => index),
    });

    expect(result.circular).toEqual({ name: "loop", self: "[circular]" });
    const many = result.many as unknown[];
    expect(many.length).toBe(101);
    expect(many.at(-1)).toBe("[truncated]");

    let node: Record<string, unknown> = result.deep as Record<string, unknown>;
    let depth = 0;
    while (typeof node.child === "object" && node.child !== null) {
      node = node.child as Record<string, unknown>;
      depth += 1;
    }
    expect(node.child).toBe("[max-depth]");
    expect(depth).toBeLessThan(10);
  });

  it("drops undefined values and survives unreadable properties", () => {
    const input: Record<string, unknown> = { keep: 1, drop: undefined };
    Object.defineProperty(input, "boom", {
      enumerable: true,
      get(): never {
        throw new Error("unreadable");
      },
    });
    const result = sanitizeLogFields(input);
    expect(result).toEqual({ keep: 1, boom: "[unreadable]" });
  });

  it("returns an empty object for non-object roots", () => {
    expect(sanitizeLogFields(null as unknown as Record<string, unknown>)).toEqual({});
    expect(sanitizeLogFields([] as unknown as Record<string, unknown>)).toEqual({});
  });
});

describe("parseSentryDsn", () => {
  it("parses a standard DSN into endpoint and public key", () => {
    expect(parseSentryDsn("https://publickey123@o12345.ingest.sentry.io/67890")).toEqual({
      endpoint: "https://o12345.ingest.sentry.io/api/67890/envelope/",
      publicKey: "publickey123",
    });
  });

  it("keeps self-hosted path prefixes", () => {
    expect(parseSentryDsn("https://key@errors.example.com/sentry/42")).toEqual({
      endpoint: "https://errors.example.com/sentry/api/42/envelope/",
      publicKey: "key",
    });
  });

  it.each([
    null,
    undefined,
    "",
    "   ",
    "not a url",
    "ftp://key@example.com/1",
    "https://example.com/1",
    "https://key@example.com/notanumber",
    "https://key:pass@example.com/1",
    "https://key@example.com/1?query=1",
    "https://key@example.com/1#hash",
    `https://${"a".repeat(300)}@example.com/1`,
    `https://key@example.com/${"9".repeat(2_100)}`,
  ])("rejects invalid DSN %s", (dsn) => {
    expect(parseSentryDsn(dsn)).toBeNull();
  });
});

describe("buildSentryEnvelopeRequest", () => {
  const dsn = "https://publickey123@o12345.ingest.sentry.io/67890";
  const eventId = "0123456789abcdef0123456789abcdef";
  const baseInput = {
    dsn,
    eventId,
    timestamp: "2026-12-20T10:00:00.000Z",
    service: "osquest-worker",
    environment: "production",
    release: "v2.0.0",
  } as const;

  it("builds a valid envelope with scrubbed exception and context", () => {
    const request = buildSentryEnvelopeRequest({
      ...baseInput,
      error: new Error("failed for person@example.com token ghp_1234567890abcdef"),
      context: {
        jobId: "job-1",
        email: "person@example.com",
        authorization: "Bearer topsecret",
        detail: "ip 203.0.113.7",
      },
    });
    expect(request).not.toBeNull();
    if (request === null) return;

    expect(request.url).toBe("https://o12345.ingest.sentry.io/api/67890/envelope/");
    expect(request.eventId).toBe(eventId);
    expect(request.headers).toEqual({
      "content-type": "application/x-sentry-envelope",
      "x-sentry-auth":
        "Sentry sentry_version=7, sentry_client=osquest/2.0, sentry_key=publickey123",
    });

    const lines = request.body.trimEnd().split("\n");
    expect(lines).toHaveLength(3);
    const envelopeHeader = JSON.parse(lines[0] ?? "{}") as Record<string, unknown>;
    expect(envelopeHeader).toEqual({
      event_id: eventId,
      sent_at: "2026-12-20T10:00:00.000Z",
    });
    expect(JSON.parse(lines[1] ?? "{}")).toEqual({
      type: "event",
      content_type: "application/json",
    });

    const event = JSON.parse(lines[2] ?? "{}") as Record<string, unknown>;
    expect(event.event_id).toBe(eventId);
    expect(event.timestamp).toBe(1797760800);
    expect(event.platform).toBe("javascript");
    expect(event.level).toBe("error");
    expect(event.logger).toBe("osquest-worker");
    expect(event.environment).toBe("production");
    expect(event.release).toBe("v2.0.0");
    expect(event.exception).toEqual({
      values: [{ type: "Error", value: "failed for [redacted-email] token [redacted]" }],
    });
    const extra = event.extra as Record<string, unknown>;
    expect(extra.jobId).toBe("job-1");
    expect(extra.email).toBe("[redacted]");
    expect(extra.authorization).toBe("[redacted]");
    expect(extra.detail).toBe("ip [redacted-ip]");
    expect(typeof extra.errorStack).toBe("string");

    for (const secret of [
      "person@example.com",
      "ghp_1234567890abcdef",
      "topsecret",
      "203.0.113.7",
    ]) {
      expect(request.body).not.toContain(secret);
    }
  });

  it("omits optional environment and release and sanitizes them when present", () => {
    const request = buildSentryEnvelopeRequest({
      dsn,
      eventId,
      timestamp: "2026-12-20T10:00:00.000Z",
      service: "osquest-web",
      environment: " staging@example.com ",
      release: " build https://user:pass@example.com/x ",
      error: "boom",
      context: {},
    });
    expect(request).not.toBeNull();
    if (request === null) return;
    const event = JSON.parse(request.body.trimEnd().split("\n")[2] ?? "{}") as Record<
      string,
      unknown
    >;
    expect(event.environment).toBe("[redacted-email]");
    expect(String(event.release)).not.toContain("pass");
    expect(event.exception).toEqual({
      values: [{ type: "NonError", value: "boom" }],
    });
    expect(event.extra).toEqual({});
  });

  it.each([
    ["invalid DSN", { ...baseInput, dsn: "nope" }],
    ["short event id", { ...baseInput, eventId: "abc" }],
    ["uppercase event id", { ...baseInput, eventId: "0123456789ABCDEF0123456789ABCDEF" }],
    ["invalid timestamp", { ...baseInput, timestamp: "not-a-date" }],
    ["empty service", { ...baseInput, service: "   " }],
  ])("returns null for %s", (_label, input) => {
    expect(buildSentryEnvelopeRequest({ ...input, error: new Error("x") })).toBeNull();
  });

  it("never embeds the DSN itself in the request", () => {
    const request = buildSentryEnvelopeRequest({
      ...baseInput,
      error: new Error(`failed using ${dsn}`),
    });
    expect(request).not.toBeNull();
    if (request === null) return;
    expect(request.body).not.toContain(dsn);
    expect(request.url).not.toContain("publickey123");
    expect(request.headers["x-sentry-auth"]).toContain("sentry_key=publickey123");
  });
});
