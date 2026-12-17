import { type JobContext, makeJobContext, type RuntimeParts } from "./context";
import { emptyStats, RateLimitedSignal } from "./github-port";
import type { JobName } from "./payloads";
import { parseJobPayload } from "./payloads";
import { finishJobRun, startJobRun } from "./store";

export type JobHandler<TName extends JobName = JobName> = (
  ctx: JobContext,
  payload: import("./payloads").JobPayload<TName>,
) => Promise<void>;

function errorKind(error: unknown): string {
  if (error instanceof RateLimitedSignal) return "rate_limited";
  if (error instanceof Error) return error.name;
  return "unknown";
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function statError(
  kind: string,
  message: string,
  repoId?: string,
): { repoId?: string; kind: string; message: string } {
  return repoId === undefined ? { kind, message } : { repoId, kind, message };
}

function payloadSummary(payload: unknown): Record<string, unknown> {
  if (payload === null || typeof payload !== "object") return {};
  const record = payload as Record<string, unknown>;
  const summary: Record<string, unknown> = {};
  if (typeof record.repoId === "string") summary.repoId = record.repoId;
  if (Array.isArray(record.tags)) summary.tags = record.tags;
  return summary;
}

/** Runs one job with job_runs accounting, pino correlation logging, and rate-limit deferral. */
export class JobRunner {
  readonly #parts: RuntimeParts;
  readonly #handlers: Readonly<Record<JobName, JobHandler>>;
  readonly #extraHandlers: Partial<Record<JobName, JobHandler>>;

  constructor(
    parts: RuntimeParts,
    handlers: Readonly<Record<JobName, JobHandler>>,
    extraHandlers: Partial<Record<JobName, JobHandler>> = {},
  ) {
    this.#parts = parts;
    this.#handlers = handlers;
    this.#extraHandlers = extraHandlers;
  }

  handlerFor(name: JobName): JobHandler {
    const handler = this.#extraHandlers[name] ?? this.#handlers[name];
    if (handler === undefined) {
      throw new Error(`No handler registered for job ${name}`);
    }
    return handler as JobHandler;
  }

  async run<TName extends JobName>(
    name: TName,
    rawPayload: unknown,
    correlationId = `direct-${name}`,
    repoIdForLog?: string,
  ): Promise<ReturnType<typeof emptyStats>> {
    const stats = emptyStats();
    const startedAt = this.#parts.now();
    let payload: import("./payloads").JobPayload<TName>;
    try {
      payload = parseJobPayload(name, rawPayload);
    } catch (error) {
      stats.errors.push(statError("validation", errorMessage(error), repoIdForLog));
      const runId = await startJobRun(this.#parts.pool, name, {
        correlationId,
        ...payloadSummary(rawPayload),
      }).catch(() => null);
      if (runId !== null) {
        await finishJobRun(this.#parts.pool, runId, "failed", {
          ...stats,
          durationMs: this.#parts.now().getTime() - startedAt.getTime(),
        }).catch(() => undefined);
      }
      throw error;
    }

    const runId = await startJobRun(this.#parts.pool, name, {
      correlationId,
      ...payloadSummary(payload),
    });
    const ctx = makeJobContext(this.#parts, name, correlationId, stats);
    try {
      await this.handlerFor(name)(ctx, payload);
    } catch (error) {
      if (error instanceof RateLimitedSignal && this.#parts.defer !== undefined) {
        const handled = await this.#parts
          .defer(name, payload, error.resetAt, error.resource)
          .catch(() => false);
        if (handled) {
          stats.deferred = true;
          stats.resetAt = error.resetAt.toISOString();
          stats.errors.push(statError("rate_limited", error.message, repoIdForLog));
          ctx.logger.info(
            { resetAt: error.resetAt.toISOString(), resource: error.resource },
            "rate limited; job deferred until reset",
          );
          await finishJobRun(this.#parts.pool, runId, "succeeded", {
            ...stats,
            durationMs: this.#parts.now().getTime() - startedAt.getTime(),
          });
          return stats;
        }
      }
      stats.errors.push(statError(errorKind(error), errorMessage(error), repoIdForLog));
      await finishJobRun(this.#parts.pool, runId, "failed", {
        ...stats,
        durationMs: this.#parts.now().getTime() - startedAt.getTime(),
      }).catch(() => undefined);
      throw error;
    }
    await finishJobRun(this.#parts.pool, runId, "succeeded", {
      ...stats,
      durationMs: this.#parts.now().getTime() - startedAt.getTime(),
    });
    return stats;
  }
}
