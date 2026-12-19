/**
 * Internal domain types. GitHub JSON shapes never cross the package boundary.
 * GitHub IDs are always bigint (or string node IDs), never JS numbers.
 */
import type { GitHubError } from "./errors";

export type TestsTouched = "yes" | "no" | "unknown";

/** Repo facts aligned with packages/db's repos table. */
export interface RepoFacts {
  readonly githubId: bigint;
  readonly nodeId: string;
  readonly owner: string;
  readonly name: string;
  readonly fullName: string;
  readonly description: string | null;
  readonly primaryLanguage: string | null;
  readonly topics: readonly string[];
  readonly licenseSpdx: string | null;
  readonly stars: number;
  readonly forks: number;
  readonly openIssuesCount: number;
  readonly pushedAt: Date | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
  readonly defaultBranch: string;
  readonly isArchived: boolean;
  readonly isFork: boolean;
  readonly isEmpty: boolean;
  readonly visibility: string;
}

/** Issue facts aligned with packages/db's issues table. */
export interface IssueFacts {
  readonly githubId: bigint;
  readonly nodeId: string;
  readonly number: number;
  readonly title: string;
  readonly bodyExcerpt: string | null;
  /** Distinct path-like references counted from the full body before truncation. */
  readonly mentionedFilesCount: number;
  readonly state: "open" | "closed";
  readonly labels: readonly string[];
  readonly commentsCount: number;
  readonly authorLogin: string | null;
  readonly githubCreatedAt: Date;
  readonly githubUpdatedAt: Date;
}

export interface ContributorFacts {
  readonly githubId: bigint;
  readonly nodeId: string;
  readonly login: string;
  readonly contributions: number;
  readonly avatarUrl: string | null;
  readonly htmlUrl: string | null;
}

export interface FileFacts {
  readonly path: string;
  readonly name: string;
  readonly sha: string;
  readonly size: number;
  readonly encoding: string;
  /** Decoded text for base64/utf-8 content, null when GitHub returned no content. */
  readonly content: string | null;
  readonly truncated: boolean;
  readonly htmlUrl: string | null;
  readonly downloadUrl: string | null;
}

export interface DirectoryEntryFacts {
  readonly path: string;
  readonly name: string;
  readonly sha: string;
  readonly size: number;
  readonly type: string;
}

export type FileEntryFacts =
  | { readonly kind: "file"; readonly file: FileFacts }
  | { readonly kind: "directory"; readonly entries: readonly DirectoryEntryFacts[] };

export type GetRepoResult =
  | { readonly notModified: true }
  | { readonly notModified: false; readonly repo: RepoFacts; readonly renamedFrom: string | null };

export type GetFileContentResult =
  { readonly notModified: true } | { readonly notModified: false; readonly entry: FileEntryFacts };

export type GetReadmeResult =
  { readonly notModified: true } | { readonly notModified: false; readonly file: FileFacts };

export type ListContributorsResult =
  | { readonly notModified: true }
  | { readonly notModified: false; readonly contributors: readonly ContributorFacts[] };

export interface SearchRepositoriesResult {
  readonly totalCount: number;
  readonly incompleteResults: boolean;
  readonly items: readonly RepoFacts[];
}

export interface IssuesPageResult {
  readonly issues: readonly IssueFacts[];
  readonly hasNextPage: boolean;
  readonly nextCursor: string | null;
}

export interface RepoLanguageFacts {
  readonly name: string;
  readonly sizeBytes: number;
  readonly color: string | null;
}

export interface RepoOverview {
  readonly repo: RepoFacts;
  readonly languages: readonly RepoLanguageFacts[];
  readonly licenseName: string | null;
  readonly openIssueCount: number;
}

export interface MergedPrRepositoryFacts {
  readonly githubId: bigint;
  readonly nodeId: string;
  readonly databaseId: number | null;
  readonly fullName: string;
  readonly ownerLogin: string;
  readonly name: string;
}

export interface ClosingIssueRef {
  readonly number: number;
  readonly repoFullName: string | null;
}

export interface MergedPrFacts {
  readonly nodeId: string;
  readonly number: number;
  readonly title: string;
  readonly url: string;
  readonly authorLogin: string | null;
  readonly mergedAt: Date;
  readonly mergedByLogin: string | null;
  readonly additions: number;
  readonly deletions: number;
  readonly changedFiles: number;
  readonly repository: MergedPrRepositoryFacts;
  readonly closingIssues: readonly ClosingIssueRef[];
  /** When "unknown", consumers MUST treat it as false (no test bonus). */
  readonly testsTouched: TestsTouched;
  readonly filesTruncated: boolean;
  readonly updatedAt: Date;
}

export interface UserMergedPullRequestsResult {
  readonly pullRequests: readonly MergedPrFacts[];
  /** True when the maximum page count stopped pagination before the cutoff. */
  readonly truncated: boolean;
  /** Continuation cursor when truncated; null otherwise. */
  readonly nextCursor: string | null;
  readonly pagesFetched: number;
}

export interface BatchRepoStatsItem {
  readonly nodeId: string;
  readonly repo: RepoFacts | null;
  readonly error: GitHubError | null;
}

/** State of one pull request, used by detect-reversals. */
export interface PullRequestStateFacts {
  readonly number: number;
  readonly nodeId: string;
  readonly url: string;
  readonly state: "open" | "closed";
  readonly merged: boolean;
  readonly mergedAt: Date | null;
}

/** State of one issue, used to detect reopened closing issues. */
export interface IssueStateFacts {
  readonly number: number;
  readonly state: "open" | "closed";
  readonly stateReason: string | null;
}

/** Result of scanning a merged PR's timeline for a merged revert PR. */
export interface RevertDetectionFacts {
  readonly reverted: boolean;
  readonly revertPrNumber: number | null;
  readonly revertPrUrl: string | null;
  /** True when the page cap stopped the scan before reaching the end of the timeline. */
  readonly truncated: boolean;
}
