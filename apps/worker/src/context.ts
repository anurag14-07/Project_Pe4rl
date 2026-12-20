import type { Database } from "@osquest/db";
import type { Pool } from "pg";
import type { Logger } from "pino";
import type { AiRuntime } from "./ai/runtime";
import type { WorkerErrorReporter } from "./error-tracking";
import { countingPort, emptyStats, type GitHubPort, type JobStats } from "./github-port";
import type { JobName, JobPayload } from "./payloads";

export interface EnqueueOptions {
  readonly singletonKey?: string;
  readonly singletonSeconds?: number;
  readonly priority?: number;
  readonly startAfter?: Date;
}

export type EnqueueFn = (
  name: JobName,
  data: JobPayload,
  options?: EnqueueOptions,
) => Promise<string | null>;

export type DeferFn = (
  name: JobName,
  data: JobPayload,
  resetAt: Date,
  resource: string,
) => Promise<boolean>;

/** Email delivery settings available to worker jobs (Resend REST via fetch). */
export interface EmailConfig {
  readonly resendApiKey: string | null;
  readonly from: string;
  readonly curatorEmail: string | null;
}

export interface RuntimeParts {
  readonly pool: Pool;
  readonly db: Database;
  readonly github: GitHubPort;
  readonly logger: Logger;
  readonly now: () => Date;
  readonly signal: AbortSignal;
  readonly enqueue: EnqueueFn;
  readonly defer?: DeferFn;
  readonly fetchFn: typeof fetch;
  readonly siteUrl: string;
  readonly revalidateSecret: string;
  readonly isDev: boolean;
  readonly ai: AiRuntime | null;
  readonly email: EmailConfig;
  /** Optional Sentry-compatible reporter for unhandled job failures. */
  readonly errorReporter?: WorkerErrorReporter | null;
}

export interface JobContext extends Omit<RuntimeParts, "github"> {
  readonly github: GitHubPort;
  readonly stats: JobStats;
  readonly jobName: JobName;
  readonly correlationId: string;
  revalidate(tags: readonly string[], reason?: string): Promise<void>;
}

export function makeJobContext(
  parts: RuntimeParts,
  jobName: JobName,
  correlationId: string,
  stats: JobStats = emptyStats(),
): JobContext {
  const logger = parts.logger.child({ correlationId, job: jobName });
  const ctx: JobContext = {
    ...parts,
    github: countingPort(parts.github, stats),
    stats,
    jobName,
    correlationId,
    logger,
    async revalidate(tags, reason) {
      try {
        await parts.enqueue("revalidate-web", { tags: [...tags], reason }, {});
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (parts.isDev) {
          logger.debug({ err: message, tags }, "revalidate enqueue failed");
        } else {
          logger.warn({ err: message, tags }, "revalidate enqueue failed");
        }
      }
    },
  };
  return ctx;
}
