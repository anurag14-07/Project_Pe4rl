import { describe, expect, it, vi } from "vitest";
import { createWebLogger, shouldLogWebLevel } from "./logger";

function createLineMock() {
  return vi.fn((_line: string): void => undefined);
}

function captureSink() {
  const lines: Record<"debug" | "info" | "warn" | "error", ReturnType<typeof createLineMock>> = {
    debug: createLineMock(),
    info: createLineMock(),
    warn: createLineMock(),
    error: createLineMock(),
  };
  return { lines };
}

describe("shouldLogWebLevel", () => {
  it.each([
    ["trace", "debug", true],
    ["debug", "debug", true],
    ["info", "debug", false],
    ["info", "info", true],
    ["warn", "info", false],
    ["warn", "warn", true],
    ["error", "warn", false],
    ["error", "error", true],
    ["fatal", "error", true],
    ["silent", "error", false],
  ] as const)("level %s allows %s=%s", (configured, entry, expected) => {
    expect(shouldLogWebLevel(configured, entry)).toBe(expected);
  });
});

describe("createWebLogger", () => {
  it("emits single-line JSON with service, level, timestamp and message", () => {
    const { lines } = captureSink();
    const logger = createWebLogger({
      level: "debug",
      sink: lines,
      now: () => new Date("2026-12-20T10:00:00.000Z"),
      baseFields: { requestId: "req-1" },
    });

    logger.info("hello", { count: 2 });

    expect(lines.info).toHaveBeenCalledTimes(1);
    const line = lines.info.mock.calls[0]?.[0] as string;
    expect(line).not.toContain("\n");
    expect(JSON.parse(line)).toEqual({
      requestId: "req-1",
      count: 2,
      level: "info",
      time: "2026-12-20T10:00:00.000Z",
      service: "osquest-web",
      msg: "hello",
    });
  });

  it("redacts sensitive keys and scrubs PII in messages and nested values", () => {
    const { lines } = captureSink();
    const logger = createWebLogger({ level: "info", sink: lines });

    logger.error("failed for user@example.com with ghp_1234567890abcdef", {
      authorization: "Bearer secret-token",
      email: "user@example.com",
      clientIp: "203.0.113.7",
      detail: "contact a@b.co at 198.51.100.2",
      nested: { password: "hunter2", ok: "fine" },
    });

    const output = JSON.stringify(lines.error.mock.calls);
    expect(output).not.toContain("user@example.com");
    expect(output).not.toContain("ghp_1234567890abcdef");
    expect(output).not.toContain("secret-token");
    expect(output).not.toContain("203.0.113.7");
    expect(output).not.toContain("a@b.co");
    expect(output).not.toContain("198.51.100.2");
    expect(output).not.toContain("hunter2");

    const parsed = JSON.parse(lines.error.mock.calls[0]?.[0] as string) as Record<string, unknown>;
    expect(parsed.authorization).toBe("[redacted]");
    expect(parsed.email).toBe("[redacted]");
    expect(parsed.clientIp).toBe("[redacted]");
    expect(parsed.detail).toBe("contact [redacted-email] at [redacted-ip]");
    expect(parsed.msg).toBe("failed for [redacted-email] with [redacted]");
    expect(parsed.nested).toEqual({ password: "[redacted]", ok: "fine" });
  });

  it("respects the configured level", () => {
    const { lines } = captureSink();
    const logger = createWebLogger({ level: "warn", sink: lines });
    logger.debug("hidden");
    logger.info("hidden");
    logger.warn("shown");
    logger.error("shown");
    expect(lines.debug).not.toHaveBeenCalled();
    expect(lines.info).not.toHaveBeenCalled();
    expect(lines.warn).toHaveBeenCalledTimes(1);
    expect(lines.error).toHaveBeenCalledTimes(1);

    const silent = captureSink();
    const silentLogger = createWebLogger({ level: "silent", sink: silent.lines });
    silentLogger.error("nope");
    expect(silent.lines.error).not.toHaveBeenCalled();
  });

  it("merges child fields and lets record metadata win over field spoofing", () => {
    const { lines } = captureSink();
    const logger = createWebLogger({ sink: lines }).child({ job: "sync", requestId: "r1" });
    logger.info("msg", { level: "debug", msg: "spoofed", requestId: "r2" });
    const parsed = JSON.parse(lines.info.mock.calls[0]?.[0] as string) as Record<string, unknown>;
    expect(parsed.job).toBe("sync");
    expect(parsed.requestId).toBe("r2");
    expect(parsed.level).toBe("info");
    expect(parsed.msg).toBe("msg");
  });

  it("never throws when serialization or the sink fails", () => {
    const throwingSink = {
      debug: createLineMock(),
      info: vi.fn((_line: string): void => {
        throw new Error("sink down");
      }),
      warn: createLineMock(),
      error: createLineMock(),
    };
    const logger = createWebLogger({ sink: throwingSink });
    expect(() => logger.info("still fine", { ok: true })).not.toThrow();

    const circular: Record<string, unknown> = {};
    circular.self = circular;
    const { lines } = captureSink();
    const safe = createWebLogger({ sink: lines });
    expect(() => safe.info("cycle", circular)).not.toThrow();
    const parsed = JSON.parse(lines.info.mock.calls[0]?.[0] as string) as {
      self?: { self?: string };
    };
    expect(parsed.self?.self).toBe("[circular]");
  });
});
