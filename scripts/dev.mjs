#!/usr/bin/env node
import { spawn, spawnSync } from "node:child_process";
import { copyFileSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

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

const dockerCheck = run("docker", ["compose", "version"], { stdio: "ignore" });
if (!dockerCheck.ok) {
  console.error("\nDocker with the Compose plugin is required for local Postgres.");
  console.error("Install and start Docker Desktop, then run `pnpm dev` again.");
  process.exit(1);
}

console.log("Starting Postgres (no-op when it is already running and healthy)...");
const postgres = run("docker", ["compose", "up", "-d", "--wait", "postgres"]);
if (!postgres.ok) {
  console.error("\nFailed to start Postgres. Is the Docker engine running?");
  process.exit(postgres.code || 1);
}

const turbo = spawn(
  isWindows ? "pnpm.cmd" : "pnpm",
  [
    "exec",
    "turbo",
    "run",
    "dev",
    "--filter=@osquest/web",
    "--filter=@osquest/worker",
    "--ui=stream",
  ],
  {
    cwd: root,
    stdio: "inherit",
    shell: isWindows,
  },
);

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
