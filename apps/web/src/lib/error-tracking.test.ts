import { describe, expect, it, vi } from "vitest";
import { createWebErrorReporter } from "./error-tracking";
import type { WebLogger } from "./logger";

function fakeLogger() {
  const warn = vi.fn();
  const error = vi.fn();
  const logger: WebLogger = {
    debug: vi.fn(),
    info: vi.fn(),
    warn,
    error,
    child: () => logger,
  };
  return { logger, warn, error };
}

const DSN = "https://publickey123@o12345.ingest.sentry.io/67890";
const EVENT_ID = "0123456789abcdef0123456789abcdef";

describe("createWebErrorReporter", () => {
  it("logs locally and skips network calls when no DSN is configured", async () => {
    const fetchFn = vi.fn();
    const { logger, error, warn } = fakeLogger();
    const reporter = createWebErrorReporter({ logger, fetchFn: fetchFn as never });

    await reporter.captureError(new Error("boom"), { path: "/x" });

    expect(error).toHaveBeenCalledTimes(1);
    expect(warn).not.toHaveBeenCalled();
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("posts a scrubbed Sentry envelope to the parsed endpoint", async () => {
    const fetchFn = vi.fn(async () => new Response("{}", { status: 200 }));
    const { logger, error, warn } = fakeLogger();
    const reporter = createWebErrorReporter({
      dsn: DSN,
      service: "osquest-web",
      environment: "test",
      release: "v2.0.0",
      logger,
      fetchFn: fetchFn as unknown as typeof fetch,
      now: () => new Date("2026-12-20T10:00:00.000Z"),
      generateEventId: () => EVENT_ID,
    });

    await reporter.captureError(
      new Error("failed for user@example.com token ghp_1234567890abcdef"),
      {
        path: "/repos/a/b",
        email: "user@example.com",
        authorization: "Bearer super-secret",
        clientIp: "203.0.113.7",
      },
    );

    expect(error).toHaveBeenCalledTimes(1);
    expect(warn).not.toHaveBeenCalled();
    expect(fetchFn).toHaveBeenCalledTimes(1);
    const [url, init] = fetchFn.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://o12345.ingest.sentry.io/api/67890/envelope/");
    expect(init.method).toBe("POST");
    expect(init.headers).toMatchObject({
      "content-type": "application/x-sentry-envelope",
      "x-sentry-auth":
        "Sentry sentry_version=7, sentry_client=osquest/2.0, sentry_key=publickey123",
    });
    expect(init.body).toContain(EVENT_ID);
    expect(init.body).toContain("/repos/a/b");
    for (const secret of [
      "user@example.com",
      "ghp_1234567890abcdef",
      "super-secret",
      "203.0.113.7",
    ]) {
      expect(String(init.body)).not.toContain(secret);
    }

    const eventLogger = fakeLogger();
    const localReporter = createWebErrorReporter({ logger: eventLogger.logger });
    await localReporter.captureError(new Error("secret user@example.com"));
    const output = JSON.stringify(eventLogger.error.mock.calls);
    expect(output).not.toContain("user@example.com");
  });

  it("swallows transport failures and logs only the event id and error type", async () => {
    const fetchFn = vi.fn(async () => {
      throw new Error("network down for user@example.com");
    });
    const { logger, error, warn } = fakeLogger();
    const reporter = createWebErrorReporter({
      dsn: DSN,
      logger,
      fetchFn: fetchFn as unknown as typeof fetch,
      generateEventId: () => EVENT_ID,
    });

    await expect(reporter.captureError(new Error("boom"))).resolves.toBeUndefined();
    expect(error).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledTimes(1);
    const warnFields = warn.mock.calls[0]?.[1] as Record<string, unknown>;
    expect(warnFields).toEqual({ errorType: "Error", eventId: EVENT_ID });
  });

  it("does not send anything for malformed DSNs or event ids", async () => {
    const fetchFn = vi.fn();
    const { logger } = fakeLogger();
    const badDsn = createWebErrorReporter({
      dsn: "not-a-dsn",
      logger,
      fetchFn: fetchFn as never,
    });
    await badDsn.captureError(new Error("boom"));

    const badId = createWebErrorReporter({
      dsn: DSN,
      logger,
      fetchFn: fetchFn as never,
      generateEventId: () => "short",
    });
    await badId.captureError(new Error("boom"));

    expect(fetchFn).not.toHaveBeenCalled();
  });
});
