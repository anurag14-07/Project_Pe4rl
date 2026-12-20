import { describe, expect, it, vi } from "vitest";
import { createDb, safeDatabaseErrorCode } from "./client";

describe("safeDatabaseErrorCode", () => {
  it("returns only whitelisted codes and otherwise unknown", () => {
    expect(safeDatabaseErrorCode(pgError("57P01"))).toBe("57P01");
    expect(safeDatabaseErrorCode(pgError("ECONNRESET"))).toBe("ECONNRESET");
    expect(safeDatabaseErrorCode(pgError("bad code"))).toBe("unknown");
    expect(safeDatabaseErrorCode(pgError(undefined))).toBe("unknown");
    expect(safeDatabaseErrorCode(new Error("message with postgresql://secret"))).toBe("unknown");
    expect(safeDatabaseErrorCode(null)).toBe("unknown");
  });
});

// The pool is lazy: constructing it does not open a connection, so these tests
// need no database. Emitting `error` exercises the same listener pg-pool calls
// when an idle client is terminated by a server restart/failover.
const PLACEHOLDER_URL = "postgresql://unused:unused@127.0.0.1:1/unused";

function pgError(code: unknown): Error & { code?: unknown } {
  const error = new Error("terminating connection due to administrator command") as Error & {
    code?: unknown;
  };
  error.code = code;
  return error;
}

describe("createDb pool error handling", () => {
  it("attaches an error listener even without a callback so idle errors do not crash", async () => {
    const handle = createDb(PLACEHOLDER_URL);
    try {
      expect(handle.pool.listenerCount("error")).toBeGreaterThanOrEqual(1);
      expect(() => handle.pool.emit("error", pgError("57P01"), new Date())).not.toThrow();
    } finally {
      await handle.close();
    }
  });

  it("reports only whitelisted Postgres error codes", async () => {
    const onPoolError = vi.fn();
    const handle = createDb(PLACEHOLDER_URL, { onPoolError });
    try {
      handle.pool.emit("error", pgError("57P01"), new Date());
      handle.pool.emit("error", pgError("ECONNRESET"), new Date());
      handle.pool.emit("error", pgError("bad code with spaces"), new Date());
      handle.pool.emit("error", pgError(undefined), new Date());
      handle.pool.emit("error", "not an error object", new Date());
      expect(onPoolError.mock.calls).toEqual([
        ["57P01"],
        ["ECONNRESET"],
        ["unknown"],
        ["unknown"],
        ["unknown"],
      ]);
    } finally {
      await handle.close();
    }
  });

  it("swallows callback failures so a logger bug cannot take down the pool", async () => {
    const handle = createDb(PLACEHOLDER_URL, {
      onPoolError: () => {
        throw new Error("sink failed");
      },
    });
    try {
      expect(() => handle.pool.emit("error", pgError("57P01"), new Date())).not.toThrow();
    } finally {
      await handle.close();
    }
  });
});
