import { loadWebEnv } from "@osquest/config";
import { createDb, type Database, type DatabaseHandle } from "@osquest/db";

declare global {
  var __osquestDbHandle: DatabaseHandle | undefined;
}

/** Process-wide DB handle (server only). Web reads Postgres, never GitHub. */
export function getDbHandle(): DatabaseHandle {
  if (globalThis.__osquestDbHandle === undefined) {
    globalThis.__osquestDbHandle = createDb(loadWebEnv().DATABASE_URL, { max: 10 });
  }
  return globalThis.__osquestDbHandle;
}

export function getDb(): Database {
  return getDbHandle().db;
}
