import { describe, expect, it } from "vitest";
import { createWorkerLogger } from "./logging";

function captureDestination() {
  const lines: string[] = [];
  return {
    lines,
    destination: {
      write(chunk: string): void {
        for (const line of chunk.split("\n")) {
          if (line.trim().length > 0) lines.push(line);
        }
      },
    },
  };
}

function parseLines(lines: readonly string[]): Array<Record<string, unknown>> {
  return lines.map((line) => JSON.parse(line) as Record<string, unknown>);
}

describe("createWorkerLogger", () => {
  it("writes single-line JSON with the worker service and scrubbed fields", () => {
    const { lines, destination } = captureDestination();
    const logger = createWorkerLogger("info", { destination });

    logger.info({ job: "sync-repo", correlationId: "job-1", count: 2 }, "synced");

    expect(lines).toHaveLength(1);
    expect(lines[0]).not.toContain("\n");
    const record = parseLines(lines)[0] as Record<string, unknown>;
    expect(record.service).toBe("osquest-worker");
    expect(record.level).toBe(30);
    expect(record.msg).toBe("synced");
    expect(record.job).toBe("sync-repo");
    expect(record.correlationId).toBe("job-1");
    expect(record.count).toBe(2);
  });

  it("redacts credentials and PII in fields and free-form messages", () => {
    const { lines, destination } = captureDestination();
    const logger = createWorkerLogger("info", { destination });

    logger.error(
      {
        authorization: "Bearer super-secret",
        email: "person@example.com",
        clientIp: "203.0.113.7",
        databaseUrl: "postgresql://user:pass@db.example.com:5432/osquest",
        nested: { password: "hunter2", note: "reach a@b.co" },
      },
      "failed for person@example.com using ghp_1234567890abcdef",
    );

    const output = lines.join("\n");
    for (const secret of [
      "super-secret",
      "person@example.com",
      "203.0.113.7",
      "user:pass",
      "hunter2",
      "a@b.co",
      "ghp_1234567890abcdef",
    ]) {
      expect(output).not.toContain(secret);
    }

    const record = parseLines(lines)[0] as Record<string, unknown>;
    expect(record.msg).toBe("failed for [redacted-email] using [redacted]");
    expect(record.authorization).toBe("[redacted]");
    expect(record.email).toBe("[redacted]");
    expect(record.clientIp).toBe("[redacted]");
    expect(record.nested).toEqual({ password: "[redacted]", note: "reach [redacted-email]" });
  });

  it("respects the configured level and supports child loggers", () => {
    const { lines, destination } = captureDestination();
    const logger = createWorkerLogger("warn", { destination }).child({ job: "rate-ai" });

    logger.debug("hidden");
    logger.info("hidden");
    logger.warn("shown");
    logger.error("shown");

    expect(lines).toHaveLength(2);
    const records = parseLines(lines);
    expect(records.map((record) => record.msg)).toEqual(["shown", "shown"]);
    expect(records.every((record) => record.job === "rate-ai")).toBe(true);
  });

  it("survives circular structured fields", () => {
    const { lines, destination } = captureDestination();
    const logger = createWorkerLogger("info", { destination });
    const circular: Record<string, unknown> = { name: "loop" };
    circular.self = circular;

    expect(() => logger.info(circular, "cycle")).not.toThrow();
    const record = parseLines(lines)[0] as Record<string, unknown>;
    expect(record.name).toBe("loop");
    expect(record.self).toBe("[circular]");
  });
});
