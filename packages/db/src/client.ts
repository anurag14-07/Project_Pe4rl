import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "./schema";

export type Database = NodePgDatabase<typeof schema>;

export interface DatabaseHandle {
  readonly db: Database;
  readonly pool: Pool;
  close(): Promise<void>;
}

export interface CreateDbOptions {
  readonly max?: number;
  readonly connectionTimeoutMillis?: number;
  /**
   * Called with a short, whitelisted Postgres error code when an idle pooled
   * connection fails (for example during a database restart/failover). The
   * error object is never passed through so callers cannot accidentally log
   * connection parameters or credentials. The pool always handles the event
   * so a dropped idle client cannot crash the process.
   */
  readonly onPoolError?: (code: string) => void;
}

const SAFE_ERROR_CODE = /^[A-Za-z0-9_]{1,40}$/;

/**
 * Extracts a short, whitelisted Postgres error code (or `"unknown"`) so error
 * events from pg pools/clients can be logged without exposing connection
 * parameters or credentials.
 */
export function safeDatabaseErrorCode(error: unknown): string {
  if (typeof error === "object" && error !== null) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === "string" && SAFE_ERROR_CODE.test(code)) return code;
  }
  return "unknown";
}

/**
 * Creates a Drizzle client backed by a pg Pool. The connection string is never
 * logged or embedded in error messages. Idle-client `error` events are always
 * handled because an unhandled pg Pool error terminates the Node process.
 */
export function createDb(connectionString: string, options: CreateDbOptions = {}): DatabaseHandle {
  const pool = new Pool({
    connectionString,
    max: options.max ?? 10,
    connectionTimeoutMillis: options.connectionTimeoutMillis ?? 10_000,
    application_name: "osquest-db",
  });
  pool.on("error", (error) => {
    try {
      options.onPoolError?.(safeDatabaseErrorCode(error));
    } catch {
      // Error reporting must never crash the pool/process.
    }
  });
  return {
    db: drizzle(pool, { schema }),
    pool,
    close: () => pool.end(),
  };
}
