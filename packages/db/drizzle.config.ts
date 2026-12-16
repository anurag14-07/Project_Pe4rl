import { resolveDatabaseUrl } from "@osquest/config";
import { defineConfig } from "drizzle-kit";

export default defineConfig({
  dialect: "postgresql",
  schema: "./src/schema/index.ts",
  out: "./drizzle",
  dbCredentials: { url: resolveDatabaseUrl() },
  strict: true,
  verbose: true,
});
