#!/usr/bin/env node
import { spawn, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";
import { classifyDatabaseUrl, DATABASE_URL_CLASS } from "./lib/database-url.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const isWindows = process.platform === "win32";

// Make `pnpm install && pnpm dev` work on a fresh clone. The generated .env uses
// local-only placeholders from .env.example and is ignored by git.
const envFile = path.join(root, ".env");
const exampleFile = path.join(root, ".env.example");
if (!existsSync(envFile)) {
  if (!existsSync(exampleFile)) {
    console.error("Missing .env.example; cannot create .env.");
    process.exit(1);
  }
  copyFileSync(exampleFile, envFile);
  console.log("Created .env from .env.example (local development placeholders).");
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: root,
    stdio: "inherit",
    ...options,
  });
  if (result.error) {
    return { ok: false, code: 1 };
  }
  return { ok: result.status === 0, code: result.status ?? 1 };
}

/**
 * Reads a single key from .env. Only the requested value is returned; the rest of
 * the file is never logged. A malformed file yields undefined so @osquest/config
 * reports the problem with the variable name instead of this script guessing.
 */
function readEnvValue(key) {
  try {
    const parsed = parseEnv(readFileSync(envFile, "utf8"));
    return parsed[key];
  } catch {
    return undefined;
  }
}

function startLocalPostgres() {
  const dockerCheck = run("docker", ["compose", "version"], { stdio: "ignore" });
  if (!dockerCheck.ok) {
    console.error("\nDocker with the Compose plugin is required for local Postgres.");
    console.error("Install and start Docker Desktop, or point DATABASE_URL at a hosted");
    console.error("database in .env and run `pnpm dev` again.");
    process.exit(1);
  }

  console.log("Starting Postgres (no-op when it is already running and healthy)...");
  const postgres = run("docker", ["compose", "up", "-d", "--wait", "postgres"]);
  if (!postgres.ok) {
    console.error("\nFailed to start Postgres. Is the Docker engine running?");
    process.exit(postgres.code || 1);
  }
}

// Shell/CI values win over .env, matching the loading order in @osquest/config.
const databaseUrl = process.env.DATABASE_URL ?? readEnvValue("DATABASE_URL");
const databaseLocation = classifyDatabaseUrl(databaseUrl);

if (databaseLocation === DATABASE_URL_CLASS.local) {
  startLocalPostgres();
} else if (databaseLocation === DATABASE_URL_CLASS.remote) {
  // Hosted Postgres (for example Neon) is not managed by docker-compose.yml, so
  // touching Docker here would either fail or start an unused container.
  console.log("DATABASE_URL points to a hosted database; skipping Docker Compose.");
} else {
  console.warn("DATABASE_URL is missing or not a postgres:// URL; skipping Docker Compose.");
  console.warn("The worker fails fast at startup with a message naming the variable.");
}

const turboArgs = [
  "exec",
  "turbo",
  "run",
  "dev",
  "--filter=@osquest/web",
  "--filter=@osquest/worker",
  "--ui=stream",
];

// On Windows pnpm is a .cmd shim, so it must run through the shell. Pass a single
// command string there: spawning with `shell: true` plus an args array triggers
// Node's DEP0190 deprecation warning. All arguments here are constants.
const turbo = isWindows
  ? spawn(`pnpm ${turboArgs.join(" ")}`, {
      cwd: root,
      stdio: "inherit",
      shell: true,
    })
  : spawn("pnpm", turboArgs, {
      cwd: root,
      stdio: "inherit",
    });

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    if (!turbo.killed) {
      turbo.kill(signal);
    }
  });
}

turbo.on("error", (error) => {
  console.error(`Failed to start web and worker: ${error.message}`);
  process.exit(1);
});

turbo.on("exit", (code, signal) => {
  if (signal) {
    process.kill(process.pid, signal);
    return;
  }
  process.exit(code ?? 0);
});
