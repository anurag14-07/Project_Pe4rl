import { describe, expect, it } from "vitest";
import { WORKER_READY_MESSAGE } from "./ready";

describe("@osquest/worker", () => {
  it("has the ready message the entrypoint logs", () => {
    expect(WORKER_READY_MESSAGE).toBe("ready");
  });
});
