import { scrubPiiText } from "@osquest/core";
import {
  claimDiscoveryRequest,
  completeDiscoveryRequest,
  type DiscoveryCandidateInput,
  type DiscoveryRequestRecord,
  expireStaleDiscoveryRequests,
  failDiscoveryRequest,
  requeueDiscoveryRequest,
} from "@osquest/db";
import type { RepoFacts } from "@osquest/github";
import type { JobContext } from "../context";
import { RateLimitedSignal } from "../github-port";
import type { ProcessDiscoveryRequestsPayload } from "../payloads";
import { listRepoGithubIds } from "../store";
import {
  DEFAULT_DISCOVER_QUERIES,
  iterateSearchCandidates,
  passesQualityGates,
} from "./discover-repos";

/** Queued admin requests handled per tick (at most one can be active at a time). */
export const DEFAULT_DISCOVERY_REQUESTS_LIMIT = 5;
/** A running request older than this is treated as abandoned by a crashed worker. */
export const DISCOVERY_REQUEST_STALE_MS = 30 * 60_000;
const DISCOVERY_MAX_PAGES_PER_QUERY = 2;
const DISCOVERY_PER_PAGE = 100;
const MAX_JOB_ERROR_LENGTH = 1000;

interface DiscoveryProgress {
  readonly queries: number;
  candidatesFound: number;
  rejected: number;
  skippedExisting: number;
  selected: number;
}

function newProgress(): DiscoveryProgress {
  return {
    queries: DEFAULT_DISCOVER_QUERIES.length,
    candidatesFound: 0,
    rejected: 0,
    skippedExisting: 0,
    selected: 0,
  };
}

function toCandidateInput(
  facts: RepoFacts,
  evidence: Record<string, unknown>,
): DiscoveryCandidateInput {
  return {
    githubId: facts.githubId.toString(),
    nodeId: facts.nodeId,
    owner: facts.owner,
    name: facts.name,
    fullName: facts.fullName,
    description: facts.description,
    primaryLanguage: facts.primaryLanguage,
    topics: [...facts.topics],
    licenseSpdx: facts.licenseSpdx,
    stars: facts.stars,
    forks: facts.forks,
    openIssuesCount: facts.openIssuesCount,
    pushedAt: facts.pushedAt,
    githubCreatedAt: facts.createdAt,
    defaultBranch: facts.defaultBranch,
    isArchived: facts.isArchived,
    isFork: facts.isFork,
    discoveryEvidence: evidence,
    qualityGateStatus: "pass",
  };
}

async function collectCandidates(
  ctx: JobContext,
  request: DiscoveryRequestRecord,
  progress: DiscoveryProgress,
): Promise<DiscoveryCandidateInput[]> {
  if (ctx.signal.aborted) return [];
  const known = await listRepoGithubIds(ctx.pool);
  const now = ctx.now();
  const selected: DiscoveryCandidateInput[] = [];

  for await (const { facts, evidence } of iterateSearchCandidates(
    ctx,
    DEFAULT_DISCOVER_QUERIES,
    DISCOVERY_MAX_PAGES_PER_QUERY,
    DISCOVERY_PER_PAGE,
    now,
  )) {
    progress.candidatesFound += 1;
    if (ctx.signal.aborted) break;
    if (!passesQualityGates(facts, now)) {
      progress.rejected += 1;
      continue;
    }
    const key = facts.githubId.toString();
    if (known.has(key)) {
      progress.skippedExisting += 1;
      continue;
    }
    known.add(key);
    selected.push(toCandidateInput(facts, evidence));
    progress.selected += 1;
    if (selected.length >= request.resultLimit) break;
  }
  return selected;
}

function errorText(error: unknown): string {
  return scrubPiiText(error instanceof Error ? error.message : String(error), MAX_JOB_ERROR_LENGTH);
}

function isAbort(error: unknown, ctx: JobContext): boolean {
  return ctx.signal.aborted || (error instanceof Error && error.name === "AbortError");
}

async function requeue(ctx: JobContext, request: DiscoveryRequestRecord): Promise<boolean> {
  try {
    const result = await requeueDiscoveryRequest(ctx.db, {
      requestId: request.id,
      now: ctx.now(),
    });
    return result.kind === "requeued";
  } catch (error) {
    ctx.stats.errors.push({ kind: "requeue", message: errorText(error) });
    ctx.logger.warn(
      { requestId: request.id, err: errorText(error) },
      "discovery request requeue failed",
    );
    return false;
  }
}

/**
 * Process queued admin-triggered discovery requests.
 *
 * Expires abandoned running requests first, then claims the oldest queued
 * request at a time, searches GitHub with the shared discovery queries and
 * quality gates, and persists up to the request's `result_limit` passing,
 * brand-new repositories as `pending` + `hidden` review items. Rate limits
 * requeue the request and bubble up so the runner defers the job; any other
 * failure marks only that request failed (with scrubbed stats/error) and the
 * loop continues.
 */
export async function processDiscoveryRequestsHandler(
  ctx: JobContext,
  payload: ProcessDiscoveryRequestsPayload,
): Promise<void> {
  const limit = payload.limit ?? DEFAULT_DISCOVERY_REQUESTS_LIMIT;
  let claimed = 0;
  let completed = 0;
  let failed = 0;
  let requeued = 0;

  try {
    const now = ctx.now();
    const expired = await expireStaleDiscoveryRequests(ctx.db, {
      now,
      staleBefore: new Date(now.getTime() - DISCOVERY_REQUEST_STALE_MS),
    });
    ctx.stats.staleTimedOut = expired.expired;

    for (let processed = 0; processed < limit; processed += 1) {
      if (ctx.signal.aborted) break;
      const claim = await claimDiscoveryRequest(ctx.db, { now: ctx.now() });
      if (claim.kind === "none") break;
      claimed += 1;
      const request = claim.request;
      const progress = newProgress();

      try {
        const candidates = await collectCandidates(ctx, request, progress);
        if (ctx.signal.aborted) {
          if (await requeue(ctx, request)) requeued += 1;
          break;
        }
        const result = await completeDiscoveryRequest(ctx.db, {
          requestId: request.id,
          candidates,
          stats: { ...progress },
          now: ctx.now(),
        });
        if (result.kind === "completed") {
          completed += 1;
        } else {
          ctx.logger.warn(
            { requestId: request.id, outcome: result.kind },
            "discovery request completion skipped",
          );
        }
      } catch (error) {
        if (error instanceof RateLimitedSignal) {
          if (await requeue(ctx, request)) requeued += 1;
          throw error;
        }
        if (isAbort(error, ctx)) {
          if (await requeue(ctx, request)) requeued += 1;
          break;
        }
        const message = errorText(error);
        const marked = await failDiscoveryRequest(ctx.db, {
          requestId: request.id,
          errorMessage: message,
          stats: { ...progress },
          now: ctx.now(),
        });
        if (marked.kind === "failed") failed += 1;
        ctx.stats.errors.push({
          kind: error instanceof Error ? error.name : "unknown",
          message,
        });
        ctx.logger.warn({ requestId: request.id, err: message }, "discovery request failed");
      }
    }
  } finally {
    ctx.stats.claimed = claimed;
    ctx.stats.completed = completed;
    ctx.stats.failed = failed;
    ctx.stats.requeued = requeued;
  }
}
