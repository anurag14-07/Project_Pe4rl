/**
 * OSQuest database package: Drizzle schema, migrations and typed query helpers.
 * Schema tables are internal; consumers use the helpers exported from ./queries.
 */
export const PACKAGE_NAME = "@osquest/db";

export {
  type CreateDbOptions,
  createDb,
  type Database,
  type DatabaseHandle,
  safeDatabaseErrorCode,
} from "./client";
export * from "./queries";
