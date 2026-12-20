import type { DatabaseHandle } from "@osquest/db";
import { awardDecorations } from "@osquest/db";
import {
  openTestDatabase,
  resetTestData,
  resolveSafeTestDatabaseUrl,
} from "@osquest/db/test-support";
import pino from "pino";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createRuntime } from "../runtime";
import { FakeGitHub } from "../testing/fake-github";

let hasTestDb = true;
try {
  resolveSafeTestDatabaseUrl();
} catch {
  hasTestDb = false;
}

const NOW = new Date("2026-12-20T12:00:00.000Z");
const DAY_MS = 24 * 60 * 60 * 1000;
const SITE_URL = "https://osquest.example/";

let nextGithubId = 710_000_000_000n;
function nextBigIntString(): string {
  nextGithubId += 1n;
  return nextGithubId.toString();
}

function makeRuntime(handle: DatabaseHandle) {
  return createRuntime({
    pool: handle.pool,
    db: handle.db,
    github: new FakeGitHub(),
    logger: pino({ level: "silent" }),
    boss: null,
    now: () => new Date(NOW),
    fetchFn: (async () =>
      new Response(JSON.stringify({ ok: true }), { status: 200 })) as typeof fetch,
    siteUrl: SITE_URL,
    revalidateSecret: "test-revalidate-secret-0123456789",
    isDev: true,
  });
}

async function seedUser(
  handle: DatabaseHandle,
  input: {
    login: string;
    email?: string | null;
    emailNotifications?: boolean;
    bannedAt?: Date;
  },
): Promise<string> {
  const result = await handle.pool.query<{ id: string }>(
    `INSERT INTO users (github_id, login, email, email_notifications, banned_at)
     VALUES ($1::bigint, $2, $3, $4, $5)
     RETURNING id::text AS id`,
    [
      nextBigIntString(),
      input.login,
      input.email ?? null,
      input.emailNotifications ?? true,
      input.bannedAt ?? null,
    ],
  );
  const id = result.rows[0]?.id;
  if (id === undefined) throw new Error("seedUser failed");
  return id;
}

async function insertEvent(
  handle: DatabaseHandle,
  input: {
    userId: string;
    prNodeId: string;
    points: number;
    createdAt: Date;
    reason?: "merged_pr" | "revert" | "bonus" | "adjustment";
    meta?: Record<string, unknown>;
  },
): Promise<void> {
  await handle.pool.query(
    `INSERT INTO point_events (user_id, pr_node_id, pr_url, points, reason, meta, created_at)
     VALUES ($1::uuid, $2, $3, $4::int, $5::point_reason, $6::jsonb, $7)`,
    [
      input.userId,
      input.prNodeId,
      `https://github.com/acme/widget/pull/${input.prNodeId}`,
      input.points,
      input.reason ?? "merged_pr",
      JSON.stringify(input.meta ?? {}),
      input.createdAt,
    ],
  );
}

function mergeMeta(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    repoFullName: "acme/widget",
    repoLanguage: "TypeScript",
    repoStars: 50,
    repoListedAt: new Date(NOW.getTime() - 30 * DAY_MS).toISOString(),
    ratingAtClaim: 1800,
    prNumber: 1,
    ...overrides,
  };
}

describe.skipIf(!hasTestDb)("evaluate-decorations job", () => {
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

  it("sweeps non-banned users once, creates notifications/emails, and keeps decorations after reversal", async () => {
    const alice = await seedUser(handle, {
      login: "deco-alice",
      email: "alice@example.com",
    });
    const banned = await seedUser(handle, {
      login: "deco-banned",
      bannedAt: new Date("2026-12-01T00:00:00.000Z"),
    });
    const noEvents = await seedUser(handle, { login: "deco-idle" });
    await insertEvent(handle, {
      userId: alice,
      prNodeId: "PR_1",
      points: 750,
      createdAt: new Date(NOW.getTime() - 2 * DAY_MS),
      meta: mergeMeta(),
    });
    await insertEvent(handle, {
      userId: banned,
      prNodeId: "PR_2",
      points: 750,
      createdAt: new Date(NOW.getTime() - 2 * DAY_MS),
      meta: mergeMeta(),
    });
    void noEvents;

    const runtime = makeRuntime(handle);
    const stats = await runtime.runner.run("evaluate-decorations", {});
    expect(stats.itemsProcessed).toBe(1);
    expect(stats.decorationsAwarded).toBe(5);
    expect(stats.notificationsCreated).toBe(5);
    expect(stats.emailsQueued).toBe(5);
    expect(stats.errors).toEqual([]);

    const owned = await handle.pool.query<{ key: string }>(
      `SELECT d.key
       FROM user_decorations ud
       JOIN decorations d ON d.id = ud.decoration_id
       WHERE ud.user_id = $1::uuid
       ORDER BY d.key`,
      [alice],
    );
    expect(owned.rows.map((row) => row.key)).toEqual([
      "early_bird",
      "first_merge",
      "frame_blazing",
      "frame_kindled",
      "helped_small_repo",
    ]);

    const notified = await handle.pool.query<{ count: number }>(
      "SELECT count(*)::int AS count FROM user_notifications WHERE user_id = $1::uuid",
      [alice],
    );
    expect(notified.rows[0]?.count).toBe(5);
    const emails = await handle.pool.query<{ count: number; text: string }>(
      "SELECT count(*)::int AS count, min(text) AS text FROM email_deliveries",
    );
    expect(emails.rows[0]?.count).toBe(5);
    expect(emails.rows[0]?.text).toContain(`${SITE_URL}u/deco-alice`);

    const bannedOwned = await handle.pool.query<{ count: number }>(
      "SELECT count(*)::int AS count FROM user_decorations WHERE user_id = $1::uuid",
      [banned],
    );
    expect(bannedOwned.rows[0]?.count).toBe(0);

    const repeat = await runtime.runner.run("evaluate-decorations", {});
    expect(repeat.itemsProcessed).toBe(1);
    expect(repeat.decorationsAwarded).toBe(0);
    expect(repeat.notificationsCreated).toBe(0);
    expect(repeat.emailsQueued).toBe(0);
    expect(
      (
        await handle.pool.query<{ count: number }>(
          "SELECT count(*)::int AS count FROM user_notifications WHERE user_id = $1::uuid",
          [alice],
        )
      ).rows[0]?.count,
    ).toBe(5);
    expect(
      (
        await handle.pool.query<{ count: number }>(
          "SELECT count(*)::int AS count FROM email_deliveries",
        )
      ).rows[0]?.count,
    ).toBe(5);

    // Point reversal lowers the current total but never revokes earned decorations.
    await insertEvent(handle, {
      userId: alice,
      prNodeId: "PR_1",
      points: -750,
      reason: "revert",
      createdAt: new Date(NOW.getTime() - DAY_MS),
      meta: {},
    });
    const afterReversal = await runtime.runner.run("evaluate-decorations", {});
    expect(afterReversal.decorationsAwarded).toBe(0);
    expect(
      (
        await handle.pool.query<{ count: number }>(
          "SELECT count(*)::int AS count FROM user_decorations WHERE user_id = $1::uuid",
          [alice],
        )
      ).rows[0]?.count,
    ).toBe(5);
  });

  it("evaluates a single user payload and honors muted emails and missing users", async () => {
    const target = await seedUser(handle, {
      login: "deco-target",
      email: "target@example.com",
      emailNotifications: false,
    });
    const other = await seedUser(handle, { login: "deco-other", email: "other@example.com" });
    await insertEvent(handle, {
      userId: target,
      prNodeId: "PR_t1",
      points: 750,
      createdAt: new Date(NOW.getTime() - 2 * DAY_MS),
      meta: mergeMeta(),
    });
    await insertEvent(handle, {
      userId: other,
      prNodeId: "PR_o1",
      points: 750,
      createdAt: new Date(NOW.getTime() - 2 * DAY_MS),
      meta: mergeMeta(),
    });

    const runtime = makeRuntime(handle);
    const stats = await runtime.runner.run("evaluate-decorations", { userId: target });
    expect(stats.itemsProcessed).toBe(1);
    expect(stats.decorationsAwarded).toBe(5);
    expect(stats.notificationsCreated).toBe(5);
    expect(stats.emailsQueued).toBe(0);
    expect(
      (
        await handle.pool.query<{ count: number }>(
          "SELECT count(*)::int AS count FROM user_decorations WHERE user_id = $1::uuid",
          [other],
        )
      ).rows[0]?.count,
    ).toBe(0);

    const missingStats = await runtime.runner.run("evaluate-decorations", {
      userId: crypto.randomUUID(),
    });
    expect(missingStats.itemsProcessed).toBe(1);
    expect(missingStats.decorationsAwarded).toBe(0);
    expect(missingStats.errors).toEqual([]);

    await expect(runtime.runner.run("evaluate-decorations", { batchSize: 0 })).rejects.toThrow(
      /Invalid payload/,
    );

    // Direct helper ownership error paths still surface through the DB helper.
    const unknown = await awardDecorations(handle.db, {
      userId: target,
      keys: ["not_a_decoration"],
      now: NOW,
    });
    expect(unknown).toMatchObject({ kind: "ok", unknownKeys: ["not_a_decoration"] });
  });

  it("stops before processing users when the shutdown signal is already aborted", async () => {
    const user = await seedUser(handle, { login: "deco-aborted" });
    await insertEvent(handle, {
      userId: user,
      prNodeId: "PR_a1",
      points: 750,
      createdAt: new Date(NOW.getTime() - 2 * DAY_MS),
      meta: mergeMeta(),
    });
    const controller = new AbortController();
    controller.abort();
    const runtime = createRuntime({
      pool: handle.pool,
      db: handle.db,
      github: new FakeGitHub(),
      logger: pino({ level: "silent" }),
      boss: null,
      now: () => new Date(NOW),
      signal: controller.signal,
      fetchFn: (async () =>
        new Response(JSON.stringify({ ok: true }), { status: 200 })) as typeof fetch,
      siteUrl: SITE_URL,
      revalidateSecret: "test-revalidate-secret-0123456789",
      isDev: true,
    });
    const stats = await runtime.runner.run("evaluate-decorations", {});
    expect(stats.aborted).toBe(true);
    expect(stats.itemsProcessed).toBe(0);
    expect(
      (
        await handle.pool.query<{ count: number }>(
          "SELECT count(*)::int AS count FROM user_decorations WHERE user_id = $1::uuid",
          [user],
        )
      ).rows[0]?.count,
    ).toBe(0);
  });
});
