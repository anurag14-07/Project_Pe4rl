import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { z } from "zod";
import {
  gqlBatchResponseSchema,
  gqlIssuesPageResponseSchema,
  gqlRepoOverviewResponseSchema,
  gqlUserMergedPrsResponseSchema,
} from "../schemas/graphql";
import {
  restContentSchema,
  restContributorsSchema,
  restErrorSchema,
  restFileSchema,
  restIssueStateSchema,
  restIssuesSchema,
  restPullRequestStateSchema,
  restRepoSchema,
  restSearchRepositoriesSchema,
  restTimelineSchema,
} from "../schemas/rest";

function fixture(relativePath: string): unknown {
  const raw = readFileSync(new URL(relativePath, import.meta.url), "utf8");
  return JSON.parse(raw) as unknown;
}

const REST_CONTRACTS: readonly (readonly [string, z.ZodType])[] = [
  ["./rest/repo-active.json", restRepoSchema],
  ["./rest/repo-archived.json", restRepoSchema],
  ["./rest/repo-empty.json", restRepoSchema],
  ["./rest/repo-renamed.json", restRepoSchema],
  ["./rest/error-404.json", restErrorSchema],
  ["./rest/contributors.json", restContributorsSchema],
  ["./rest/file-codeowners.json", restFileSchema],
  ["./rest/file-directory.json", restContentSchema],
  ["./rest/file-large.json", restFileSchema],
  ["./rest/readme.json", restFileSchema],
  ["./rest/issues-page-1.json", restIssuesSchema],
  ["./rest/issues-page-2.json", restIssuesSchema],
  ["./rest/issues-page-3.json", restIssuesSchema],
  ["./rest/search-repositories.json", restSearchRepositoriesSchema],
  ["./rest/pull-request-merged.json", restPullRequestStateSchema],
  ["./rest/pull-request-unmerged.json", restPullRequestStateSchema],
  ["./rest/issue-state-open.json", restIssueStateSchema],
  ["./rest/issue-state-closed.json", restIssueStateSchema],
  ["./rest/timeline-reverted.json", restTimelineSchema],
  ["./rest/timeline-clean.json", restTimelineSchema],
];

const GRAPHQL_CONTRACTS: readonly (readonly [string, z.ZodType])[] = [
  ["./graphql/repo-overview.json", gqlRepoOverviewResponseSchema],
  ["./graphql/issues-page.json", gqlIssuesPageResponseSchema],
  ["./graphql/user-merged-prs-page-1.json", gqlUserMergedPrsResponseSchema],
  ["./graphql/user-merged-prs-page-2.json", gqlUserMergedPrsResponseSchema],
  ["./graphql/user-merged-prs-unknown.json", gqlUserMergedPrsResponseSchema],
  ["./graphql/user-not-found.json", gqlUserMergedPrsResponseSchema],
  ["./graphql/batch-repo-stats.json", gqlBatchResponseSchema],
  ["./graphql/error-ratelimited.json", gqlRepoOverviewResponseSchema],
];

describe("fixture contract (REST)", () => {
  it.each(REST_CONTRACTS)("validates %s against its zod schema", (file, schema) => {
    const result = schema.safeParse(fixture(file));
    expect(result.success, result.success ? "" : JSON.stringify(result.error.issues)).toBe(true);
  });
});

describe("fixture contract (GraphQL)", () => {
  it.each(GRAPHQL_CONTRACTS)("validates %s against its zod schema", (file, schema) => {
    const result = schema.safeParse(fixture(file));
    expect(result.success, result.success ? "" : JSON.stringify(result.error.issues)).toBe(true);
  });
});
