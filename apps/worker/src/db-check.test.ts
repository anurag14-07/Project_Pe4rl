import type { ClientConfig } from "pg";
import { describe, expect, it } from "vitest";
import { checkDatabase, DATABASE_CHECK_TIMEOUT_MS } from "./db-check";

const FAKE_URL =
  "postgresql://osquest_user:super-secret-password@ep-example-123456.aws.neon.tech:5432/osquest?sslmode=require";

const SECRET_FRAGMENTS = ["super-secret-password", "ep-example-123456", "postgresql://"];

interface FakeClientOptions {
  readonly connectError?: unknown;
  readonly queryError?: unknown;
  readonly endError?: unknown;
}

function setup(options: FakeClientOptions = {}) {
  const calls: string[] = [];
  let captured: ClientConfig | undefined;

  const result = checkDatabase({
    databaseUrl: FAKE_URL,
    createClient: (config) => {
      captured = config;
      return {
        async connect() {
          calls.push("connect");
          if (options.connectError !== undefined) {
            throw options.connectError;
          }
        },
        async query(text: string) {
          calls.push(`query:${text}`);
          if (options.queryError !== undefined) {
            throw options.queryError;
          }
          return undefined;
        },
        async end() {
          calls.push("end");
          if (options.endError !== undefined) {
            throw options.endError;
          }
        },
      };
    },
  });

  return { result, calls, config: () => captured };
}

describe("checkDatabase", () => {
  it("reports ok after connecting and running select 1", async () => {
    const { result, calls } = setup();

    await expect(result).resolves.toEqual({ ok: true });
    expect(calls).toEqual(["connect", "query:select 1", "end"]);
  });

  it("passes the URL plus connect and query timeouts to the client", async () => {
    const { result, config } = setup();

    await result;

    expect(config()).toMatchObject({
      connectionString: FAKE_URL,
      connectionTimeoutMillis: DATABASE_CHECK_TIMEOUT_MS,
      query_timeout: DATABASE_CHECK_TIMEOUT_MS,
      application_name: "osquest-worker",
    });
  });

  it("never tries to disable TLS verification", async () => {
    const { result, config } = setup();

    await result;

    expect(config()).not.toHaveProperty("ssl");
  });

  it("honours a custom timeout", async () => {
    const captured: ClientConfig[] = [];
    const result = await checkDatabase({
      databaseUrl: FAKE_URL,
      timeoutMs: 1_234,
      createClient: (config) => {
        captured.push(config);
        return {
          connect: async () => {},
          query: async () => undefined,
          end: async () => {},
        };
      },
    });

    expect(result).toEqual({ ok: true });
    expect(captured[0]).toMatchObject({
      connectionTimeoutMillis: 1_234,
      query_timeout: 1_234,
    });
  });

  it("maps a refused connection to a clear reason and still closes the client", async () => {
    const { result, calls } = setup({
      connectError: Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }),
    });

    await expect(result).resolves.toEqual({
      ok: false,
      reason: "connection refused (ECONNREFUSED)",
    });
    expect(calls).toContain("end");
  });

  it("maps an authentication failure", async () => {
    const { result } = setup({
      connectError: Object.assign(new Error("password authentication failed"), { code: "28P01" }),
    });

    await expect(result).resolves.toEqual({
      ok: false,
      reason: "password authentication failed (28P01)",
    });
  });

  it("maps a connect timeout", async () => {
    const { result } = setup({ connectError: new Error("timeout expired") });

    await expect(result).resolves.toEqual({
      ok: false,
      reason: `timed out after ${DATABASE_CHECK_TIMEOUT_MS} ms`,
    });
  });

  it("maps a connection lost during the query", async () => {
    const { result } = setup({
      queryError: Object.assign(new Error("Connection terminated unexpectedly"), {
        code: "ECONNRESET",
      }),
    });

    await expect(result).resolves.toEqual({
      ok: false,
      reason: "connection reset (ECONNRESET)",
    });
  });

  it("maps a TLS verification failure without weakening the check", async () => {
    const { result } = setup({
      connectError: Object.assign(new Error("unable to verify the first certificate"), {
        code: "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
      }),
    });

    await expect(result).resolves.toEqual({
      ok: false,
      reason: "TLS certificate verification failed (UNABLE_TO_VERIFY_LEAF_SIGNATURE)",
    });
  });

  it("never leaks the URL, host, password or raw message in the reason", async () => {
    const { result } = setup({
      connectError: Object.assign(new Error(`failed to connect to ${FAKE_URL}`), { code: "boom" }),
    });

    const outcome = await result;
    expect(outcome.ok).toBe(false);
    if (outcome.ok) {
      return;
    }
    for (const fragment of SECRET_FRAGMENTS) {
      expect(outcome.reason).not.toContain(fragment);
    }
    expect(outcome.reason).not.toContain("failed to connect");
  });

  it("drops a code that is not a short token", async () => {
    const { result } = setup({
      connectError: Object.assign(new Error("weird"), { code: "contains secret value" }),
    });

    await expect(result).resolves.toEqual({ ok: false, reason: "connection failed" });
  });

  it("keeps success when closing the client fails", async () => {
    const { result } = setup({ endError: new Error("socket already closed") });

    await expect(result).resolves.toEqual({ ok: true });
  });
});
