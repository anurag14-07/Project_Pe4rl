import { describe, expect, it, vi } from "vitest";
import { createWorkerErrorReporter } from "./error-tracking";
import { createWorkerLogger } from "./logging";

const DSN = "https://publickey123@o12345.ingest.sentry.io/67890";
const EVENT_ID = "0123456789abcdef0123456789abcdef";

function captureLogger() {
  const lines: string[] = [];
  const logger = createWorkerLogger("info", {
    destination: {
      write(chunk: string): void {
        for (const line of chunk.split("\n")) {
          if (line.trim().length > 0) lines.push(line);
        }
      },
    },
  });
  return { logger, lines };
}

describe("createWorkerErrorReporter", () => {
  it("logs locally and skips network calls when no DSN is configured", async () => {
    const fetchFn = vi.fn();
    const { logger, lines } = captureLogger();
    const reporter = createWorkerErrorReporter({ logger, fetchFn: fetchFn as never });

    await reporter.captureError(new Error("boom for user@example.com"), {
      job: "sync-repo",
      correlationId: "job-1",
    });

    expect(fetchFn).not.toHaveBeenCalled();
    const output = lines.join("\n");
    expect(output).not.toContain("user@example.com");
    const record = JSON.parse(lines[0] ?? "{}") as Record<string, unknown>;
    expect(record.msg).toBe("unhandled error");
    expect(record.errorType).toBe("Error");
    expect(record.job).toBe("sync-repo");
    expect(record.correlationId).toBe("job-1");
  });

  it("posts a scrubbed Sentry envelope to the parsed endpoint", async () => {
    const fetchFn = vi.fn(async () => new Response("{}", { status: 200 }));
    const { logger, lines } = captureLogger();
    const reporter = createWorkerErrorReporter({
      dsn: DSN,
      environment: "production",
      release: "v2.0.0",
      logger,
      fetchFn: fetchFn as unknown as typeof fetch,
      now: () => new Date("2026-12-20T10:00:00.000Z"),
      generateEventId: () => EVENT_ID,
    });

    await reporter.captureError(
      new Error("failed for user@example.com token ghp_1234567890abcdef"),
      {
        job: "rate-ai",
        correlationId: "job-2",
        repoId: "11111111-1111-4111-8111-111111111111",
        authorization: "Bearer super-secret",
        clientIp: "203.0.113.7",
      },
    );

    expect(fetchFn).toHaveBeenCalledTimes(1);
    const [url, init] = fetchFn.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://o12345.ingest.sentry.io/api/67890/envelope/");
    expect(init.method).toBe("POST");
    expect(init.headers).toMatchObject({
      "content-type": "application/x-sentry-envelope",
      "x-sentry-auth":
        "Sentry sentry_version=7, sentry_client=osquest/2.0, sentry_key=publickey123",
    });
    const body = String(init.body);
    expect(body).toContain(EVENT_ID);
    expect(body).toContain("rate-ai");
    for (const secret of [
      "user@example.com",
      "ghp_1234567890abcdef",
      "super-secret",
      "203.0.113.7",
    ]) {
      expect(body).not.toContain(secret);
    }
    expect(lines.join("\n")).not.toContain("user@example.com");
  });

  it("swallows transport failures and logs only the event id and error type", async () => {
    const fetchFn = vi.fn(async () => {
      throw new Error("network down for user@example.com");
    });
    const { logger, lines } = captureLogger();
    const reporter = createWorkerErrorReporter({
      dsn: DSN,
      logger,
      fetchFn: fetchFn as unknown as typeof fetch,
      generateEventId: () => EVENT_ID,
    });

    await expect(reporter.captureError(new Error("boom"))).resolves.toBeUndefined();

    const records = lines.map((line) => JSON.parse(line) as Record<string, unknown>);
    const warn = records.find((record) => record.msg === "error report failed");
    expect(warn).toBeDefined();
    expect(warn?.errorType).toBe("Error");
    expect(warn?.eventId).toBe(EVENT_ID);
    expect(lines.join("\n")).not.toContain("user@example.com");
  });

  it("does not send anything for malformed DSNs or event ids", async () => {
    const fetchFn = vi.fn();
    const { logger } = captureLogger();

    await createWorkerErrorReporter({
      dsn: "not-a-dsn",
      logger,
      fetchFn: fetchFn as never,
    }).captureError(new Error("boom"));

    await createWorkerErrorReporter({
      dsn: DSN,
      logger,
      fetchFn: fetchFn as never,
      generateEventId: () => "short",
    }).captureError(new Error("boom"));

    expect(fetchFn).not.toHaveBeenCalled();
  });
});
