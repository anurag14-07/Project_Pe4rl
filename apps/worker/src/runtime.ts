import type { Database } from "@osquest/db";
import type { Pool } from "pg";
import type { PgBoss } from "pg-boss";
import type { Logger } from "pino";
import type { AiRuntime } from "./ai/runtime";
import type { EmailConfig, RuntimeParts } from "./context";
import type { WorkerErrorReporter } from "./error-tracking";
import type { GitHubPort } from "./github-port";
import { JOB_HANDLERS } from "./jobs/index";
import type { JobName } from "./payloads";
import { JobRunner } from "./runner";

export interface RuntimeOptions {
  readonly pool: Pool;
  readonly db: Database;
  readonly github: GitHubPort;
  readonly logger: Logger;
  readonly boss?: PgBoss | null;
  readonly now?: () => Date;
  readonly signal?: AbortSignal;
  readonly fetchFn?: typeof fetch;
  readonly siteUrl: string;
  readonly revalidateSecret: string;
  readonly isDev: boolean;
  readonly ai?: AiRuntime | null;
  readonly email?: Partial<EmailConfig>;
  readonly errorReporter?: WorkerErrorReporter | null;
}

const DEFAULT_EMAIL_CONFIG: EmailConfig = {
  resendApiKey: null,
  from: "OSQuest <onboarding@resend.dev>",
  curatorEmail: null,
};

function deferredSingletonKey(name: JobName, data: unknown): string {
  if (data !== null && typeof data === "object" && "repoId" in data) {
    const repoId = (data as { repoId?: unknown }).repoId;
    if (typeof repoId === "string") {
      return `${name}:${repoId}:deferred`;
    }
  }
  return `${name}:deferred`;
}

export function createRuntime(options: RuntimeOptions): {
  readonly runner: JobRunner;
  readonly parts: RuntimeParts;
} {
  const boss = options.boss ?? null;
  let runnerRef: JobRunner | null = null;

  const parts: RuntimeParts = {
    pool: options.pool,
    db: options.db,
    github: options.github,
    logger: options.logger,
    now: options.now ?? (() => new Date()),
    signal: options.signal ?? new AbortController().signal,
    fetchFn: options.fetchFn ?? ((...args) => globalThis.fetch(...args)),
    siteUrl: options.siteUrl,
    revalidateSecret: options.revalidateSecret,
    isDev: options.isDev,
    ai: options.ai ?? null,
    email: { ...DEFAULT_EMAIL_CONFIG, ...options.email },
    errorReporter: options.errorReporter ?? null,
    enqueue: async (name, data, enqueueOptions) => {
      if (boss !== null) {
        return boss.send(name, data, {
          ...(enqueueOptions?.singletonKey !== undefined
            ? { singletonKey: enqueueOptions.singletonKey }
            : {}),
          ...(enqueueOptions?.singletonSeconds !== undefined
            ? { singletonSeconds: enqueueOptions.singletonSeconds }
            : {}),
          ...(enqueueOptions?.priority !== undefined ? { priority: enqueueOptions.priority } : {}),
          ...(enqueueOptions?.startAfter !== undefined
            ? { startAfter: enqueueOptions.startAfter }
            : {}),
        });
      }
      if (runnerRef === null) {
        throw new Error("Job runner is not initialized");
      }
      try {
        await runnerRef.run(name, data, `direct-${name}`);
      } catch (error) {
        options.logger.warn(
          { err: error instanceof Error ? error.message : String(error), job: name },
          "direct child job failed",
        );
      }
      return null;
    },
    ...(boss !== null
      ? {
          defer: async (name, data, resetAt) => {
            await boss.sendAfter(
              name,
              data,
              { singletonKey: deferredSingletonKey(name, data), singletonSeconds: 86400 },
              resetAt,
            );
            return true;
          },
        }
      : {}),
  };

  const runner = new JobRunner(parts, JOB_HANDLERS);
  runnerRef = runner;
  return { runner, parts };
}
