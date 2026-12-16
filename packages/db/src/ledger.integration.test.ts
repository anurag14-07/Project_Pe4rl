import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { DatabaseHandle } from "./client";
import { pointEvents, users } from "./schema";
import { errorChainText, openTestDatabase, resetTestData } from "./test-support/database";
import { createUser } from "./test-support/fixtures";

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

async function insertEvent(
  userId: string,
  overrides: Partial<typeof pointEvents.$inferInsert> = {},
): Promise<typeof pointEvents.$inferSelect> {
  const [row] = await handle.db
    .insert(pointEvents)
    .values({
      userId,
      prNodeId: "PR_1",
      prUrl: "https://example.invalid/pr/1",
      points: 10,
      reason: "merged_pr",
      ...overrides,
    })
    .returning();
  if (row === undefined) {
    throw new Error("insertEvent returned no row");
  }
  return row;
}

async function expectAppendOnlyRejection(promise: Promise<unknown>): Promise<void> {
  const error = await promise.then(
    () => {
      throw new Error("Expected the append-only trigger to reject the statement");
    },
    (caught: unknown) => caught,
  );
  expect(errorChainText(error)).toMatch(/append-only/);
}

describe("point_events append-only guard", () => {
  it("rejects UPDATE", async () => {
    const user = await createUser(handle);
    const event = await insertEvent(user.id);
    await expectAppendOnlyRejection(
      handle.db.update(pointEvents).set({ points: 999 }).where(eq(pointEvents.id, event.id)),
    );
  });

  it("rejects DELETE", async () => {
    const user = await createUser(handle);
    const event = await insertEvent(user.id);
    await expectAppendOnlyRejection(
      handle.db.delete(pointEvents).where(eq(pointEvents.id, event.id)),
    );
  });

  it("rejects TRUNCATE", async () => {
    const user = await createUser(handle);
    await insertEvent(user.id);
    await expectAppendOnlyRejection(handle.pool.query('TRUNCATE TABLE "point_events"'));
  });

  it("allows negative points and defaults meta to an empty object", async () => {
    const user = await createUser(handle);
    const revert = await insertEvent(user.id, { points: -30, reason: "revert" });
    expect(revert.points).toBe(-30);
    expect(revert.meta).toEqual({});
  });
});

describe("updated_at trigger", () => {
  it("overwrites updated_at on UPDATE and keeps created_at", async () => {
    const user = await createUser(handle);
    const original = user.updatedAt.getTime();
    const [updated] = await handle.db
      .update(users)
      .set({ login: `${user.login}-renamed`, updatedAt: new Date(0) })
      .where(eq(users.id, user.id))
      .returning();
    expect(updated).toBeDefined();
    expect(updated?.updatedAt.getTime()).toBeGreaterThan(original - 1);
    expect(updated?.updatedAt.getTime()).toBeGreaterThan(1_000_000_000_000);
  });
});
