import { DISCOVERY_QUEUED_CHANNEL, safeDatabaseErrorCode } from "@osquest/db";
import { Client, type Notification } from "pg";
import type { PgBoss } from "pg-boss";
import type { Logger } from "pino";
import { z } from "zod";

/**
 * Immediate wake-up for admin-triggered **Find repos** requests (option A).
 *
 * Postgres fires `repo_discovery_request_queued` when a queued request row is
 * inserted (migration 0012). Each worker keeps one dedicated LISTEN connection
 * and enqueues `process-discovery-requests` as soon as the notification lands,
 * collapsing duplicate notifications across worker replicas with pg-boss'
 * singleton throttle. The once-per-minute cron in `schedule.ts` stays as the
 * durable fallback for missed notifications (worker down/reconnecting).
 */

/** pg-boss throttle window that collapses duplicate wakes for one request. */
export const DISCOVERY_NOTIFY_SINGLETON_SECONDS = 5;

const RECONNECT_BASE_MS = 1_000;
const RECONNECT_MAX_MS = 30_000;

const requestIdSchema = z.string().uuid();

/** Validates the notify payload: the newly queued request's UUID. */
export function parseDiscoveryQueuedPayload(payload: string | undefined): string | null {
  if (payload === undefined) return null;
  const parsed = requestIdSchema.safeParse(payload);
  return parsed.success ? parsed.data : null;
}

/** pg-boss options that turn N replica wake-ups for one request into one job. */
export function discoveryNotifyJobOptions(requestId: string): {
  readonly singletonKey: string;
  readonly singletonSeconds: number;
} {
  return {
    singletonKey: `discovery-request:${requestId}`,
    singletonSeconds: DISCOVERY_NOTIFY_SINGLETON_SECONDS,
  };
}

/** Enqueues the discovery job immediately (the handler also runs on cron). */
export async function enqueueDiscoveryNotifyJob(
  boss: Pick<PgBoss, "send">,
  requestId: string,
): Promise<string | null> {
  return boss.send("process-discovery-requests", {}, discoveryNotifyJobOptions(requestId));
}

/** Minimal pg.Client surface used by the listener (separate LISTEN connection). */
export interface DiscoveryNotifyClient {
  connect(): Promise<unknown>;
  query(sql: string): Promise<unknown>;
  end(): Promise<void>;
  on(event: "notification", listener: (message: Notification) => void): unknown;
  on(event: "error", listener: (error: Error) => void): unknown;
  on(event: "end", listener: () => void): unknown;
}

export interface StartDiscoveryNotifyListenerOptions {
  readonly databaseUrl: string;
  readonly logger: Logger;
  readonly onQueued: (requestId: string) => Promise<void>;
  /** Test seam; defaults to a dedicated pg Client. */
  readonly createClient?: () => DiscoveryNotifyClient;
  /** Test seams for reconnect backoff; defaults are 1s → 30s. */
  readonly reconnectBaseMs?: number;
  readonly reconnectMaxMs?: number;
}

export interface DiscoveryNotifyListener {
  /** Resolves once LISTEN is active (or immediately if stopped before connecting). */
  readonly ready: Promise<void>;
  stop(): Promise<void>;
}

/**
 * Starts listening for queued discovery requests. Connection errors are logged
 * by whitelisted code and retried with capped exponential backoff; they never
 * crash the worker or block job processing. `stop()` closes the dedicated
 * connection and cancels pending reconnects.
 */
export function startDiscoveryNotifyListener(
  options: StartDiscoveryNotifyListenerOptions,
): DiscoveryNotifyListener {
  const { logger } = options;
  const createClient: () => DiscoveryNotifyClient =
    options.createClient ??
    (() =>
      new Client({
        connectionString: options.databaseUrl,
        application_name: "osquest-worker-discovery-notify",
        connectionTimeoutMillis: 10_000,
      }));
  const reconnectBaseMs = options.reconnectBaseMs ?? RECONNECT_BASE_MS;
  const reconnectMaxMs = options.reconnectMaxMs ?? RECONNECT_MAX_MS;

  let stopped = false;
  let current: DiscoveryNotifyClient | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let reconnectAttempt = 0;
  let resolveReady: (() => void) | null = null;
  const ready = new Promise<void>((resolve) => {
    resolveReady = resolve;
  });

  function markReady(): void {
    const resolve = resolveReady;
    resolveReady = null;
    resolve?.();
  }

  function scheduleReconnect(): void {
    if (stopped || reconnectTimer !== null) return;
    const delay = Math.min(reconnectMaxMs, reconnectBaseMs * 2 ** reconnectAttempt);
    reconnectAttempt += 1;
    logger.warn(
      { attempt: reconnectAttempt, retryInMs: delay },
      "discovery notify reconnect scheduled",
    );
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      void connect();
    }, delay);
  }

  async function handleNotification(payload: string | undefined): Promise<void> {
    const requestId = parseDiscoveryQueuedPayload(payload);
    if (requestId === null) {
      logger.warn("ignoring discovery notify with an invalid payload");
      return;
    }
    try {
      await options.onQueued(requestId);
    } catch (error) {
      logger.warn(
        { code: safeDatabaseErrorCode(error), requestId },
        "discovery notify enqueue failed",
      );
    }
  }

  async function connect(): Promise<void> {
    if (stopped) return;
    const client = createClient();
    current = client;

    client.on("notification", (message) => {
      if (current !== client || message.channel !== DISCOVERY_QUEUED_CHANNEL) return;
      void handleNotification(message.payload);
    });
    client.on("error", (error) => {
      if (current !== client) return;
      current = null;
      logger.warn({ code: safeDatabaseErrorCode(error) }, "discovery notify connection error");
      void client.end().catch(() => undefined);
      scheduleReconnect();
    });
    client.on("end", () => {
      if (current !== client) return;
      current = null;
      if (!stopped) {
        logger.warn("discovery notify connection ended");
        scheduleReconnect();
      }
    });

    try {
      await client.connect();
      if (stopped || current !== client) {
        await client.end().catch(() => undefined);
        return;
      }
      await client.query(`LISTEN ${DISCOVERY_QUEUED_CHANNEL}`);
      if (stopped || current !== client) {
        await client.end().catch(() => undefined);
        return;
      }
      reconnectAttempt = 0;
      logger.info({ channel: DISCOVERY_QUEUED_CHANNEL }, "discovery notify listener ready");
      markReady();
    } catch (error) {
      if (current !== client) {
        // A stop or error handler already closed this client.
        return;
      }
      current = null;
      logger.warn({ code: safeDatabaseErrorCode(error) }, "discovery notify connect failed");
      await client.end().catch(() => undefined);
      scheduleReconnect();
    }
  }

  async function stop(): Promise<void> {
    if (stopped) return;
    stopped = true;
    markReady();
    if (reconnectTimer !== null) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    const client = current;
    current = null;
    if (client !== null) {
      await client.end().catch(() => undefined);
    }
  }

  queueMicrotask(() => void connect());
  return { ready, stop };
}
