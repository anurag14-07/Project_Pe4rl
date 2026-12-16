import { Client, type ClientConfig } from "pg";

export const DATABASE_CHECK_TIMEOUT_MS = 5_000;

export type DatabaseCheckResult =
  { readonly ok: true } | { readonly ok: false; readonly reason: string };

/** The slice of pg's Client this check relies on, so tests can inject a fake. */
interface DatabaseClient {
  connect(): Promise<void>;
  query(text: string): Promise<unknown>;
  end(): Promise<void>;
}

export interface DatabaseCheckOptions {
  readonly databaseUrl: string;
  readonly timeoutMs?: number;
  readonly createClient?: (config: ClientConfig) => DatabaseClient;
}

const ERROR_HINTS: Readonly<Record<string, string>> = {
  ECONNREFUSED: "connection refused",
  ENOTFOUND: "host could not be resolved",
  EAI_AGAIN: "host could not be resolved",
  ETIMEDOUT: "timed out",
  ESOCKETTIMEDOUT: "timed out",
  ECONNRESET: "connection reset",
  DEPTH_ZERO_SELF_SIGNED_CERT: "TLS certificate verification failed",
  SELF_SIGNED_CERT_IN_CHAIN: "TLS certificate verification failed",
  UNABLE_TO_VERIFY_LEAF_SIGNATURE: "TLS certificate verification failed",
  UNABLE_TO_GET_ISSUER_CERT_LOCALLY: "TLS certificate verification failed",
  CERT_HAS_EXPIRED: "TLS certificate verification failed",
  ERR_TLS_CERT_ALTNAME_INVALID: "TLS certificate verification failed",
  "28P01": "password authentication failed",
  "28000": "authentication rejected",
  "3D000": "database does not exist",
  "57P03": "database is starting up or unavailable",
};

// Only short token-like codes are ever surfaced; anything else is dropped so no
// error text (which may contain the host or URL) can reach the logs.
const SAFE_CODE_PATTERN = /^[A-Za-z0-9_]{1,40}$/;

function readErrorCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null) {
    return undefined;
  }
  const { code } = error as { code?: unknown };
  if (typeof code !== "string" || !SAFE_CODE_PATTERN.test(code)) {
    return undefined;
  }
  return code;
}

function describeFailure(error: unknown, timeoutMs: number): string {
  const code = readErrorCode(error);
  if (code !== undefined) {
    const hint = ERROR_HINTS[code.toUpperCase()] ?? "connection failed";
    return `${hint} (${code})`;
  }
  // pg rejects a connect that hits connectionTimeoutMillis with this exact message.
  const isTimeout =
    error instanceof Error &&
    (error.name === "TimeoutError" || error.message === "timeout expired");
  if (isTimeout) {
    return `timed out after ${timeoutMs} ms`;
  }
  return "connection failed";
}

/**
 * One-shot connectivity probe for worker startup. Connects with a timeout, runs
 * `select 1`, and always closes the connection. Failure reasons are built from a
 * small whitelist of error codes: the database URL, host, user and password never
 * appear in the result.
 */
export async function checkDatabase(options: DatabaseCheckOptions): Promise<DatabaseCheckResult> {
  const timeoutMs = options.timeoutMs ?? DATABASE_CHECK_TIMEOUT_MS;
  const createClient = options.createClient ?? ((config: ClientConfig) => new Client(config));

  // TLS is taken from the connection string (a hosted URL carries sslmode=require,
  // which pg treats as full certificate verification). Do not add
  // `rejectUnauthorized: false` here: a certificate that does not verify must fail.
  const client = createClient({
    connectionString: options.databaseUrl,
    connectionTimeoutMillis: timeoutMs,
    query_timeout: timeoutMs,
    application_name: "osquest-worker",
  });

  try {
    await client.connect();
    await client.query("select 1");
    return { ok: true };
  } catch (error) {
    return { ok: false, reason: describeFailure(error, timeoutMs) };
  } finally {
    // end() resolves without connecting when connect() never succeeded, and may
    // itself reject if the socket is already gone.
    await client.end().catch(() => {});
  }
}
