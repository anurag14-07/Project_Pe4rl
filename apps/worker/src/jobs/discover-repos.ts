import type { RepoFacts, SearchRepositoriesResult } from "@osquest/github";
import type { JobContext } from "../context";
import { isNotFound } from "../github-port";
import type { DiscoverReposPayload } from "../payloads";
import { upsertRepoFacts } from "../store";

export const DEFAULT_DISCOVER_QUERIES: readonly string[] = [
  "topic:good-first-issue stars:>=5",
  "label:help-wanted stars:>=5",
  "topic:good-first-issue language:TypeScript",
  "topic:good-first-issue language:Python",
  "topic:good-first-issue language:Go",
  "topic:good-first-issue language:Rust",
];

export function passesQualityGates(facts: RepoFacts, now: Date): boolean {
  if (facts.licenseSpdx === null || facts.licenseSpdx.trim().length === 0) return false;
  if (facts.isArchived || facts.isFork || facts.isEmpty) return false;
  if (facts.visibility !== "public") return false;
  if (facts.openIssuesCount < 3) return false;
  if (facts.pushedAt === null) return false;
  const twelveMonthsMs = 365 * 24 * 3600_000;
  return now.getTime() - facts.pushedAt.getTime() <= twelveMonthsMs;
}

export interface SearchCandidate {
  readonly facts: RepoFacts;
  readonly evidence: Record<string, unknown>;
}

/**
 * Shared GitHub search walker used by the scheduled discovery sweep and the
 * admin-triggered discovery request job. Yields each unique repository once
 * (deduped by GitHub ID across queries/pages) with its search evidence. The
 * caller may stop early and no further GitHub calls are made.
 */
export async function* iterateSearchCandidates(
  ctx: JobContext,
  queries: readonly string[],
  maxPages: number,
  perPage: number,
  now: Date,
): AsyncGenerator<SearchCandidate> {
  const seen = new Set<string>();
  for (const query of queries) {
    if (ctx.signal.aborted) return;
    for (let page = 1; page <= maxPages; page += 1) {
      let result: SearchRepositoriesResult;
      try {
        result = await ctx.github.searchRepositories(query, {
          sort: "stars",
          order: "desc",
          perPage,
          page,
        });
      } catch (error) {
        if (isNotFound(error)) {
          break;
        }
        throw error;
      }
      for (const item of result.items) {
        const key = item.githubId.toString();
        if (seen.has(key)) continue;
        seen.add(key);
        yield {
          facts: item,
          evidence: {
            source: "search",
            query,
            page,
            perPage,
            foundAt: now.toISOString(),
          },
        };
      }
      if (result.items.length < perPage) {
        break;
      }
    }
  }
}

export async function discoverReposHandler(
  ctx: JobContext,
  payload: DiscoverReposPayload,
): Promise<void> {
  const queries = payload.queries ?? [...DEFAULT_DISCOVER_QUERIES];
  const maxPages = payload.maxPagesPerQuery ?? 2;
  const perPage = payload.perPage ?? 100;
  const now = ctx.now();
  const deduped: SearchCandidate[] = [];
  for await (const candidate of iterateSearchCandidates(ctx, queries, maxPages, perPage, now)) {
    deduped.push(candidate);
  }

  ctx.stats.candidatesFound = deduped.length;
  let rejected = 0;
  let insertedCount = 0;
  for (const { facts, evidence } of deduped) {
    if (ctx.signal.aborted) break;
    const passes = passesQualityGates(facts, now);
    if (!passes) {
      rejected += 1;
    }
    // Every discovered candidate is recorded as pending+hidden with its
    // evidence and gate result for human review; existing dismissed/removed
    // rows are never resurrected by the upsert.
    const { inserted } = await upsertRepoFacts(ctx.pool, facts, {
      insertStatus: "hidden",
      discoveryEvidence: evidence,
      qualityGateStatus: passes ? "pass" : "fail",
      now,
    });
    ctx.stats.itemsProcessed += 1;
    if (inserted) {
      insertedCount += 1;
    }
  }
  ctx.stats.rejected = rejected;
  ctx.stats.inserted = insertedCount;
}
