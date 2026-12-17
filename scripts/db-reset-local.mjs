#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";
import { localResetDecision } from "./lib/database-url.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/**
 * Drops and recreates the two local Docker databases (osquest_dev and
 * osquest_test) in the compose Postgres container. Refuses to run unless
 * DATABASE_URL — and TEST_DATABASE_URL when set — point at a loopback host,
 * so a hosted database can never be the target. URLs are never printed:
 * only the guard's variable-naming reason and database names are logged.
 */

function readEnvValue(fileName, key) {
  const file = path.join(root, fileName);
  if (!existsSync(file)) return undefined;
  try {
    return parseEnv(readFileSync(file, "utf8"))[key];
  } catch {
    return undefined;
  }
}

// Same resolution order as @osquest/config: shell environment first, then
// .env for DATABASE_URL and .env.test.local for TEST_DATABASE_URL.
const databaseUrl = process.env.DATABASE_URL ?? readEnvValue(".env", "DATABASE_URL");
const testDatabaseUrl =
  process.env.TEST_DATABASE_URL ?? readEnvValue(".env.test.local", "TEST_DATABASE_URL");

const decision = localResetDecision({ databaseUrl, testDatabaseUrl });
if (!decision.allowed) {
  console.error(`Refusing to reset local databases: ${decision.reason}`);
  process.exit(1);
}

function run(command, args) {
  // No shell: docker is a real executable on every platform, and the SQL
  // arguments below contain spaces and quotes that a shell would mangle.
  const result = spawnSync(command, args, { cwd: root, stdio: "inherit" });
  if (result.error || result.status !== 0) {
    console.error(`Command failed: ${command} ${args.join(" ")}`);
    process.exit(result.status ?? 1);
  }
}

console.log("Starting local Postgres through Docker (waits until healthy)...");
run("docker", ["compose", "up", "-d", "--wait", "postgres"]);

function psql(sql) {
  run("docker", [
    "compose",
    "exec",
    "-T",
    "postgres",
    "psql",
    "-v",
    "ON_ERROR_STOP=1",
    "-U",
    "osquest",
    "-d",
    "postgres",
    "-c",
    sql,
  ]);
}

console.log("Dropping and recreating osquest_dev and osquest_test...");
psql(
  "SELECT pg_terminate_backend(pid) FROM pg_stat_activity " +
    "WHERE datname IN ('osquest_dev', 'osquest_test') AND pid <> pg_backend_pid()",
);
psql('DROP DATABASE IF EXISTS "osquest_dev" WITH (FORCE)');
psql('DROP DATABASE IF EXISTS "osquest_test" WITH (FORCE)');
psql('CREATE DATABASE "osquest_dev" OWNER "osquest"');
psql('CREATE DATABASE "osquest_test" OWNER "osquest"');

console.log("Local databases reset: osquest_dev, osquest_test.");
console.log("Apply migrations with `pnpm db:migrate` (creates the dev schema).");
