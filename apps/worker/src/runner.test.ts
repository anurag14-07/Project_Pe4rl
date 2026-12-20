import { describe, expect, it, vi } from "vitest";
import type { RuntimeParts } from "./context";
import type { GitHubPort } from "./github-port";
import { createWorkerLogger } from "./logging";
import type { JobName } from "./payloads";
import { type JobHandler, JobRunner } from "./runner";

vi.mock("./store", () => ({
  startJobRun: vi.fn(async () => "run-1"),
  finishJobRun: vi.fn(async () => undefined),
}));

const REPO_ID = "11111111-1111-4111-8111-111111111111";

function makeParts(
  captureError: (error: unknown, context?: Readonly<Record<string, unknown>>) => Promise<void>,
) {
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
  const parts: RuntimeParts = {
    pool: {} as never,
    db: {} as never,
    github: {} as GitHubPort,
    logger,
    now: () => new Date("2026-12-20T10:00:00.000Z"),
    signal: new AbortController().signal,
    enqueue: vi.fn(async () => null),
    fetchFn: vi.fn() as unknown as typeof fetch,
    siteUrl: "https://osquest.example",
    revalidateSecret: "test-secret",
    isDev: false,
    ai: null,
    email: { resendApiKey: null, from: "OSQuest <noreply@example.com>", curatorEmail: null },
    errorReporter: { captureError },
  };
  return { parts, lines };
}

function makeRunner(parts: RuntimeParts, handler: JobHandler): JobRunner {
  return new JobRunner(parts, {
    "sync-repo": handler,
  } as unknown as Record<JobName, JobHandler>);
}

function parseLines(lines: readonly string[]): Array<Record<string, unknown>> {
  return lines.map((line) => JSON.parse(line) as Record<string, unknown>);
}

function mockReporter() {
  return vi.fn(async (_error: unknown, _context?: Readonly<Record<string, unknown>>) => undefined);
}

describe("JobRunner failure reporting", () => {
  it("reports payload validation failures with the job and correlation id", async () => {
    const captureError = mockReporter();
    const { parts, lines } = makeParts(captureError);
    const runner = makeRunner(parts, async () => undefined);

    await expect(runner.run("sync-repo", { repoId: "not-a-uuid" }, "job-7")).rejects.toThrow();

    expect(captureError).toHaveBeenCalledTimes(1);
    const call = captureError.mock.calls[0];
    expect(call?.[0]).toBeInstanceOf(Error);
    expect(call?.[1]).toEqual({ job: "sync-repo", correlationId: "job-7" });

    const records = parseLines(lines);
    const failure = records.find((record) => record.msg === "job failed");
    expect(failure).toBeDefined();
    expect(failure?.job).toBe("sync-repo");
    expect(failure?.correlationId).toBe("job-7");
    expect(failure?.errorType).toBeDefined();
  });

  it("reports handler failures with the payload repo id and never logs secrets", async () => {
    const captureError = mockReporter();
    const { parts, lines } = makeParts(captureError);
    const runner = makeRunner(parts, async () => {
      throw new Error("failed for person@example.com with ghp_1234567890abcdef");
    });

    await expect(runner.run("sync-repo", { repoId: REPO_ID }, "job-8")).rejects.toThrow();

    expect(captureError).toHaveBeenCalledTimes(1);
    const call = captureError.mock.calls[0];
    expect(call?.[0]).toBeInstanceOf(Error);
    expect(call?.[1]).toEqual({ job: "sync-repo", correlationId: "job-8", repoId: REPO_ID });

    const output = lines.join("\n");
    expect(output).not.toContain("person@example.com");
    expect(output).not.toContain("ghp_1234567890abcdef");
    const failure = parseLines(lines).find((record) => record.msg === "job failed");
    expect(failure?.repoId).toBe(REPO_ID);
  });

  it("still throws the original error when reporting itself fails", async () => {
    const captureError = vi.fn(
      async (_error: unknown, _context?: Readonly<Record<string, unknown>>) => {
        throw new Error("reporter down");
      },
    );
    const { parts } = makeParts(captureError);
    const original = new Error("original failure");
    const runner = makeRunner(parts, async () => {
      throw original;
    });

    await expect(runner.run("sync-repo", { repoId: REPO_ID }, "job-9")).rejects.toBe(original);
    expect(captureError).toHaveBeenCalledTimes(1);
  });
});
