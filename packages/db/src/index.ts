/**
 * OSQuest database package: Drizzle schema, migrations and typed query helpers.
 * Schema tables are internal; consumers use the helpers exported from ./queries.
 */
export const PACKAGE_NAME = "@osquest/db";

export { createDb, type Database, type DatabaseHandle } from "./client";
export * from "./queries";
