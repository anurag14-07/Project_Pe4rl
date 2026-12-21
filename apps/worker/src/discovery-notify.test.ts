/// <reference types="node" />
import { EventEmitter } from "node:events";
import type { Notification } from "pg";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  DISCOVERY_NOTIFY_SINGLETON_SECONDS,
  type DiscoveryNotifyClient,
  discoveryNotifyJobOptions,
  enqueueDiscoveryNotifyJob,
  parseDiscoveryQueuedPayload,
  startDiscoveryNotifyListener,
} from "./discovery-notify";
import { createWorkerLogger } from "./logging";

const REQUEST_ID = "11111111-1111-4111-8111-111111111111";

class FakeClient extends EventEmitter implements DiscoveryNotifyClient {
  connectCalls = 0;
  queryCalls: string[] = [];
  endCalls = 0;
  connectBehavior: () => Promise<unknown> = async () => undefined;

  async connect(): Promise<unknown> {
    this.connectCalls += 1;
    return this.connectBehavior();
  }

  async query(sql: string): Promise<unknown> {
    this.queryCalls.push(sql);
    return undefined;
  }

  async end(): Promise<void> {
    this.endCalls += 1;
    this.emit("end");
  }

  notify(channel: string, payload?: string): void {
    const message: Notification = { processId: 1, channel, payload };
    this.emit("notification", message);
  }
}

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

async function flush(): Promise<void> {
  for (let i = 0; i < 8; i += 1) await Promise.resolve();
}

beforeEach(() => {
  vi.useRealTimers();
});

describe("discovery notify helpers", () => {
  it("accepts only UUID payloads", () => {
    expect(parseDiscoveryQueuedPayload(REQUEST_ID)).toBe(REQUEST_ID);
    expect(parseDiscoveryQueuedPayload(undefined)).toBeNull();
    expect(parseDiscoveryQueuedPayload("")).toBeNull();
    expect(parseDiscoveryQueuedPayload("not-a-uuid")).toBeNull();
    expect(parseDiscoveryQueuedPayload(`${REQUEST_ID} extra`)).toBeNull();
  });

  it("throttles duplicate wakes per request id", () => {
    expect(discoveryNotifyJobOptions(REQUEST_ID)).toEqual({
      singletonKey: `discovery-request:${REQUEST_ID}`,
      singletonSeconds: DISCOVERY_NOTIFY_SINGLETON_SECONDS,
    });
    expect(DISCOVERY_NOTIFY_SINGLETON_SECONDS).toBeGreaterThan(0);
  });

  it("enqueues process-discovery-requests through pg-boss", async () => {
    const send = vi.fn(async () => "job-id");
    const jobId = await enqueueDiscoveryNotifyJob({ send }, REQUEST_ID);

    expect(jobId).toBe("job-id");
    expect(send).toHaveBeenCalledWith(
      "process-discovery-requests",
      {},
      discoveryNotifyJobOptions(REQUEST_ID),
    );
  });
});

describe("startDiscoveryNotifyListener", () => {
  it("listens on the discovery channel and wakes for matching notifications only", async () => {
    const client = new FakeClient();
    const onQueued = vi.fn(async () => undefined);
    const { logger } = captureLogger();
    const listener = startDiscoveryNotifyListener({
      databaseUrl: "postgres://unused.example/osquest",
      logger,
      onQueued,
      createClient: () => client,
    });

    await listener.ready;
    expect(client.queryCalls).toEqual(["LISTEN repo_discovery_request_queued"]);

    client.notify("repo_discovery_request_queued", REQUEST_ID);
    await flush();
    expect(onQueued).toHaveBeenCalledTimes(1);
    expect(onQueued).toHaveBeenCalledWith(REQUEST_ID);

    client.notify("some_other_channel", REQUEST_ID);
    client.notify("repo_discovery_request_queued", "invalid-payload");
    client.notify("repo_discovery_request_queued", undefined);
    await flush();
    expect(onQueued).toHaveBeenCalledTimes(1);

    await listener.stop();
    expect(client.endCalls).toBe(1);
  });

  it("logs only safe codes when enqueueing fails", async () => {
    const client = new FakeClient();
    const onQueued = vi.fn(async () => {
      throw Object.assign(new Error("postgres://admin:supersecret@db.example/osquest"), {
        code: "08006",
      });
    });
    const { logger, lines } = captureLogger();
    const listener = startDiscoveryNotifyListener({
      databaseUrl: "postgres://unused.example/osquest",
      logger,
      onQueued,
      createClient: () => client,
    });

    await listener.ready;
    client.notify("repo_discovery_request_queued", REQUEST_ID);
    await flush();

    const text = lines.join("\n");
    expect(text).toContain("discovery notify enqueue failed");
    expect(text).toContain("08006");
    expect(text).not.toContain("supersecret");
    expect(text).not.toContain("db.example");
    await listener.stop();
  });

  it("reconnects with capped backoff after connect failures", async () => {
    vi.useFakeTimers();
    const first = new FakeClient();
    first.connectBehavior = async () => {
      throw Object.assign(new Error("connect ECONNREFUSED db.example"), { code: "ECONNREFUSED" });
    };
    const second = new FakeClient();
    second.connectBehavior = async () => {
      throw Object.assign(new Error("connect ECONNREFUSED db.example"), { code: "ECONNREFUSED" });
    };
    const third = new FakeClient();
    const clients = [first, second, third];
    const onQueued = vi.fn(async () => undefined);
    const { logger, lines } = captureLogger();

    const listener = startDiscoveryNotifyListener({
      databaseUrl: "postgres://unused.example/osquest",
      logger,
      onQueued,
      createClient: () => {
        const client = clients.shift();
        if (client === undefined) throw new Error("unexpected reconnect");
        return client;
      },
      reconnectBaseMs: 100,
      reconnectMaxMs: 150,
    });

    await flush();
    expect(first.connectCalls).toBe(1);
    expect(first.endCalls).toBe(1);

    // First retry after 100ms fails again and schedules with the 150ms cap.
    await vi.advanceTimersByTimeAsync(100);
    await flush();
    expect(second.connectCalls).toBe(1);
    expect(second.endCalls).toBe(1);

    await vi.advanceTimersByTimeAsync(149);
    expect(third.connectCalls).toBe(0);
    expect(clients).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(third.connectCalls).toBe(1);
    expect(third.queryCalls).toEqual(["LISTEN repo_discovery_request_queued"]);

    await listener.ready;
    third.notify("repo_discovery_request_queued", REQUEST_ID);
    await flush();
    expect(onQueued).toHaveBeenCalledWith(REQUEST_ID);

    const text = lines.join("\n");
    expect(text).toContain("ECONNREFUSED");
    expect(text).not.toContain("db.example");
    await listener.stop();
  });

  it("reconnects after a live connection errors or ends, and stops cleanly", async () => {
    vi.useFakeTimers();
    const first = new FakeClient();
    const second = new FakeClient();
    const third = new FakeClient();
    const clients = [first, second, third];
    const onQueued = vi.fn(async () => undefined);
    const { logger, lines } = captureLogger();
    const listener = startDiscoveryNotifyListener({
      databaseUrl: "postgres://unused.example/osquest",
      logger,
      onQueued,
      createClient: () => {
        const client = clients.shift();
        if (client === undefined) throw new Error("unexpected reconnect");
        return client;
      },
      reconnectBaseMs: 50,
      reconnectMaxMs: 200,
    });

    await listener.ready;
    expect(onQueued).not.toHaveBeenCalled();

    // A dropped client emits error; the listener closes it and reconnects.
    first.emit("error", Object.assign(new Error("token ghp_secret123456"), { code: "08006" }));
    await flush();
    expect(first.endCalls).toBe(1);
    expect(lines.join("\n")).toContain("discovery notify connection error");
    expect(lines.join("\n")).not.toContain("ghp_secret123456");

    await vi.advanceTimersByTimeAsync(50);
    expect(second.connectCalls).toBe(1);
    expect(second.queryCalls).toEqual(["LISTEN repo_discovery_request_queued"]);

    // The reconnected client receives notifications.
    second.notify("repo_discovery_request_queued", REQUEST_ID);
    await flush();
    expect(onQueued).toHaveBeenCalledTimes(1);

    // An unexpected end also schedules a reconnect.
    second.emit("end");
    await flush();
    await vi.advanceTimersByTimeAsync(50);
    expect(third.connectCalls).toBe(1);

    // Stopping closes the active client and cancels future reconnects.
    await listener.stop();
    expect(third.endCalls).toBe(1);
    await listener.stop();
    expect(third.endCalls).toBe(1);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(clients).toHaveLength(0);
  });

  it("resolves ready and does not connect when stopped before connecting", async () => {
    vi.useFakeTimers();
    const first = new FakeClient();
    first.connectBehavior = async () => {
      throw Object.assign(new Error("offline"), { code: "ECONNREFUSED" });
    };
    const createClient = vi.fn(() => first);
    const { logger } = captureLogger();
    const listener = startDiscoveryNotifyListener({
      databaseUrl: "postgres://unused.example/osquest",
      logger,
      onQueued: async () => undefined,
      createClient,
      reconnectBaseMs: 10,
      reconnectMaxMs: 10,
    });

    await listener.stop();
    await listener.ready;
    await vi.advanceTimersByTimeAsync(1_000);

    expect(createClient).not.toHaveBeenCalled();
    expect(first.endCalls).toBe(0);

    // A stop while a connect attempt is failing and a retry is pending cancels it.
    const failing = new FakeClient();
    failing.connectBehavior = async () => {
      throw Object.assign(new Error("offline"), { code: "ECONNREFUSED" });
    };
    const secondCreate = vi.fn(() => failing);
    const second = startDiscoveryNotifyListener({
      databaseUrl: "postgres://unused.example/osquest",
      logger,
      onQueued: async () => undefined,
      createClient: secondCreate,
      reconnectBaseMs: 50,
      reconnectMaxMs: 50,
    });
    await flush();
    await second.stop();
    await second.ready;
    await vi.advanceTimersByTimeAsync(1_000);
    expect(secondCreate).toHaveBeenCalledTimes(1);
  });
});
