import { describe, expect, it } from "vitest";
import { parseJobPayload } from "./payloads";
import { JOB_SCHEDULES } from "./schedule";

describe("Part 07 job schedules", () => {
  it("registers verify-claims every 10 minutes plus a 2-minute fast lane", () => {
    const config = JOB_SCHEDULES["verify-claims"];
    expect(config.schedules).toEqual([
      { cron: "*/10 * * * *", key: "normal", data: {} },
      { cron: "*/2 * * * *", key: "fast-lane", data: { fastLane: true } },
    ]);
    expect(new Set(config.schedules?.map((entry) => entry.key)).size).toBe(2);
    expect(config.localConcurrency).toBe(1);
  });

  it("registers detect-reversals daily and expire-claims hourly", () => {
    expect(JOB_SCHEDULES["detect-reversals"].cron).toBe("0 4 * * *");
    expect(JOB_SCHEDULES["expire-claims"].cron).toBe("0 * * * *");
    expect(JOB_SCHEDULES["detect-reversals"].localConcurrency).toBe(1);
    expect(JOB_SCHEDULES["expire-claims"].localConcurrency).toBe(1);
  });

  it("validates Part 07 payloads at the queue boundary", () => {
    expect(parseJobPayload("verify-claims", {})).toEqual({});
    expect(parseJobPayload("verify-claims", { fastLane: true, limit: 5 })).toEqual({
      fastLane: true,
      limit: 5,
    });
    expect(parseJobPayload("detect-reversals", { limit: 10 })).toEqual({ limit: 10 });
    expect(parseJobPayload("expire-claims", {})).toEqual({});
    expect(() => parseJobPayload("verify-claims", { limit: 0 })).toThrow(/Invalid payload/);
    expect(() => parseJobPayload("verify-claims", { fastLane: "yes" })).toThrow(/Invalid payload/);
    expect(() => parseJobPayload("detect-reversals", { extra: true })).toThrow(/Invalid payload/);
  });

  it("registers Part 08 submission checks and email delivery every minute", () => {
    for (const name of ["check-submissions", "send-emails"] as const) {
      const config = JOB_SCHEDULES[name];
      expect(config.cron).toBe("* * * * *");
      expect(config.localConcurrency).toBe(1);
    }
    expect(parseJobPayload("check-submissions", {})).toEqual({});
    expect(parseJobPayload("check-submissions", { limit: 10 })).toEqual({ limit: 10 });
    expect(parseJobPayload("send-emails", { limit: 25 })).toEqual({ limit: 25 });
    expect(() => parseJobPayload("check-submissions", { limit: 0 })).toThrow(/Invalid payload/);
    expect(() => parseJobPayload("send-emails", { limit: 1000 })).toThrow(/Invalid payload/);
  });

  it("registers Part 09 evaluate-decorations nightly and validates its payloads", () => {
    const config = JOB_SCHEDULES["evaluate-decorations"];
    expect(config.cron).toBe("15 4 * * *");
    expect(config.localConcurrency).toBe(1);
    expect(parseJobPayload("evaluate-decorations", {})).toEqual({});
    expect(
      parseJobPayload("evaluate-decorations", {
        userId: "11111111-1111-4111-8111-111111111111",
        batchSize: 50,
      }),
    ).toEqual({
      userId: "11111111-1111-4111-8111-111111111111",
      batchSize: 50,
    });
    expect(() => parseJobPayload("evaluate-decorations", { batchSize: 0 })).toThrow(
      /Invalid payload/,
    );
    expect(() => parseJobPayload("evaluate-decorations", { userId: "not-a-uuid" })).toThrow(
      /Invalid payload/,
    );
  });

  it("registers admin discovery request processing every minute and validates its payload", () => {
    const config = JOB_SCHEDULES["process-discovery-requests"];
    expect(config.cron).toBe("* * * * *");
    expect(config.localConcurrency).toBe(1);
    expect(config.queue.expireInSeconds).toBe(1800);
    expect(config.queue.retryDelay).toBe(10);
    expect(parseJobPayload("process-discovery-requests", {})).toEqual({});
    expect(parseJobPayload("process-discovery-requests", { limit: 10 })).toEqual({ limit: 10 });
    expect(() => parseJobPayload("process-discovery-requests", { limit: 0 })).toThrow(
      /Invalid payload/,
    );
    expect(() => parseJobPayload("process-discovery-requests", { limit: 11 })).toThrow(
      /Invalid payload/,
    );
    expect(() => parseJobPayload("process-discovery-requests", { extra: true })).toThrow(
      /Invalid payload/,
    );
  });
});
