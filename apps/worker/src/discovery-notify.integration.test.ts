import type { DatabaseHandle } from "@osquest/db";
import {
  claimDiscoveryRequest,
  createOrGetDiscoveryRequest,
  requeueDiscoveryRequest,
} from "@osquest/db";
import {
  openTestDatabase,
  resetTestData,
  resolveSafeTestDatabaseUrl,
} from "@osquest/db/test-support";
import pino from "pino";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { startDiscoveryNotifyListener } from "./discovery-notify";

let hasTestDb = true;
try {
  resolveSafeTestDatabaseUrl();
} catch {
  hasTestDb = false;
}

async function waitFor(predicate: () => boolean, timeoutMs = 5_000): Promise<void> {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) {
      throw new Error("Timed out waiting for discovery notification");
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

describe.runIf(hasTestDb)("discovery notify listener integration", () => {
  let handle: DatabaseHandle;

  beforeAll(() => {
    handle = openTestDatabase();
  });
  beforeEach(async () => {
    await resetTestData(handle);
  });
  afterAll(async () => {
    await handle.close();
  });

  it("wakes on a queued request insert and stays quiet on a requeue", async () => {
    const suffix = crypto.randomUUID().slice(0, 8);
    const admin = await handle.pool.query<{ id: string }>(
      `INSERT INTO users (github_id, login, role) VALUES ($1::bigint, $2, 'admin') RETURNING id::text AS id`,
      [String(880_000 + Math.floor(Math.random() * 10_000)), `notify-admin-${suffix}`],
    );
    const adminId = admin.rows[0]?.id;
    if (adminId === undefined) throw new Error("seed admin failed");

    const received: string[] = [];
    const listener = startDiscoveryNotifyListener({
      databaseUrl: resolveSafeTestDatabaseUrl(),
      logger: pino({ level: "silent" }),
      onQueued: async (requestId) => {
        received.push(requestId);
      },
    });

    try {
      await listener.ready;
      const now = new Date();
      const created = await createOrGetDiscoveryRequest(handle.db, {
        actorId: adminId,
        now,
      });
      if (created.kind !== "created") throw new Error("expected created request");

      await waitFor(() => received.length === 1);
      expect(received).toEqual([created.request.id]);

      const claimed = await claimDiscoveryRequest(handle.db, { now });
      if (claimed.kind !== "claimed") throw new Error("expected claimed request");
      const requeued = await requeueDiscoveryRequest(handle.db, {
        requestId: created.request.id,
        now,
      });
      expect(requeued.kind).toBe("requeued");

      await new Promise((resolve) => setTimeout(resolve, 250));
      expect(received).toEqual([created.request.id]);
    } finally {
      await listener.stop();
    }
  });
});
