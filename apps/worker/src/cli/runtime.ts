import { loadAiConfig } from "@osquest/config";
import { workerEnv } from "@osquest/config/worker";
import { createDb, type DatabaseHandle } from "@osquest/db";
import { createGitHubClient } from "@osquest/github";
import pino from "pino";
import { createAiRuntime } from "../ai/runtime";
import { DbETagStore } from "../etag-db";
import { type GitHubPort, RealGitHubAdapter } from "../github-port";
import type { JobRunner } from "../runner";
import { createRuntime } from "../runtime";

export interface CliRuntime {
  readonly handle: DatabaseHandle;
  readonly github: GitHubPort;
  readonly runner: JobRunner;
  close(): Promise<void>;
}

export function createCliRuntime(githubOverride?: GitHubPort): CliRuntime {
  // Direct (non-pooler) endpoints are enforced where pg-boss starts (main.ts /
  // createPgBoss). These CLIs run handlers directly without pg-boss, so they
  // also work against a pooled dev endpoint.
  const handle = createDb(workerEnv.DATABASE_URL, { max: 5 });
  const logger = pino({ level: "silent" });
  const github =
    githubOverride ??
    new RealGitHubAdapter(
      createGitHubClient({
        tokens: workerEnv.GITHUB_TOKENS,
        etagStore: new DbETagStore(handle.pool),
      }),
    );
  const { runner } = createRuntime({
    pool: handle.pool,
    db: handle.db,
    github,
    logger,
    boss: null,
    siteUrl: workerEnv.SITE_URL,
    revalidateSecret: workerEnv.REVALIDATE_SECRET,
    isDev: workerEnv.NODE_ENV !== "production",
    ai: createAiRuntime(loadAiConfig()),
  });
  return {
    handle,
    github,
    runner,
    close: () => handle.close(),
  };
}

export function freshGitHubPort(): GitHubPort {
  // No persisted validators: the caller has no repo row yet, so no
  // conditional request may be sent (see docs/GITHUB_API_NOTES.md).
  return new RealGitHubAdapter(
    createGitHubClient({
      tokens: workerEnv.GITHUB_TOKENS,
    }),
  );
}

export function parseFlag(argv: readonly string[], name: string): string | undefined {
  const prefix = `--${name}=`;
  for (const arg of argv) {
    if (arg.startsWith(prefix)) {
      return arg.slice(prefix.length);
    }
  }
  return undefined;
}

export function hasFlag(argv: readonly string[], name: string): boolean {
  return argv.includes(`--${name}`);
}
