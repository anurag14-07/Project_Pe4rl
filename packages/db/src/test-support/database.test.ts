import { afterEach, describe, expect, it, vi } from "vitest";
import { createDb, type DatabaseHandle } from "../client";
import { openTestDatabase, resetTestData, resolveSafeTestDatabaseUrl } from "./database";

describe("test database handle branding", () => {
  let rawHandle: DatabaseHandle | undefined;
  let guardedHandle: DatabaseHandle | undefined;

  afterEach(async () => {
    vi.restoreAllMocks();
    await rawHandle?.close();
    await guardedHandle?.close();
    rawHandle = undefined;
    guardedHandle = undefined;
  });

  it("rejects resetTestData for a handle created directly with createDb() without executing SQL", async () => {
    // Bypasses openTestDatabase(): resolves the same guarded URL but builds the
    // handle directly, so it is not registered in the module-private WeakSet.
    rawHandle = createDb(resolveSafeTestDatabaseUrl(), {
      max: 1,
      connectionTimeoutMillis: 15_000,
    });
    const connectSpy = vi.spyOn(rawHandle.pool, "connect");
    const querySpy = vi.spyOn(rawHandle.pool, "query");

    const error = await resetTestData(rawHandle).then(
      () => {
        throw new Error("Expected resetTestData to reject an unbranded handle");
      },
      (caught: unknown) => caught,
    );

    expect(error).toBeInstanceOf(Error);
    const message = error instanceof Error ? error.message : String(error);
    expect(message).toMatch(/openTestDatabase/);
    expect(message).toMatch(/TEST_DATABASE_URL/);
    expect(message).not.toMatch(/postgres(?:ql)?:\/\//i);
    expect(connectSpy).not.toHaveBeenCalled();
    expect(querySpy).not.toHaveBeenCalled();
  });

  it("accepts a handle opened by openTestDatabase()", async () => {
    guardedHandle = openTestDatabase();
    await expect(resetTestData(guardedHandle)).resolves.toBeUndefined();
  });
});
