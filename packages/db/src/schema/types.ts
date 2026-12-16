import { customType } from "drizzle-orm/pg-core";

/** PostgreSQL citext, created by the initial migration via CREATE EXTENSION citext. */
export const citext = customType<{ data: string; driverData: string }>({
  dataType() {
    return "citext";
  },
});

export const tsvector = customType<{ data: string; driverData: string }>({
  dataType() {
    return "tsvector";
  },
});
