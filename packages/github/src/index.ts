/**
 * Typed GitHub REST + GraphQL client. Only apps/worker and server-side
 * admin/submission code may import this package; apps/web must never import it.
 */
export const PACKAGE_NAME = "@osquest/github";

export {
  createGitHubClient,
  type GitHubClient,
  type GitHubClientOptions,
} from "./client";
export {
  type ForbiddenError,
  type GitHubError,
  type GitHubErrorKind,
  isNotFound,
  isRetryable,
  isSchemaMismatch,
  type NotFoundError,
  type RateLimitedError,
  type SchemaMismatchError,
  type SecondaryRateLimitedError,
  type TransientError,
} from "./errors";
export {
  conditionalRequestKey,
  type ETagStore,
  type ETagValidator,
  InMemoryETagStore,
} from "./etag-store";
export {
  type BatchRepoStatsOptions,
  DEFAULT_ISSUES_PAGE_SIZE,
  DEFAULT_MAX_BATCH_ESTIMATED_COST,
  DEFAULT_MAX_PR_PAGES,
  DEFAULT_PR_PAGE_SIZE,
  GraphqlApi,
  type GraphqlApiOptions,
  INITIAL_ESTIMATED_POINTS_PER_ALIAS,
  type IssuesPageOptions,
  MAX_BATCH_ALIASES_PER_REQUEST,
  type UserMergedPullRequestsOptions,
} from "./graphql";
export {
  BASE_RETRY_DELAY_MS,
  DEFAULT_HTTP_TIMEOUT_MS,
  DEFAULT_MAX_ATTEMPTS,
  DEFAULT_MAX_REDIRECTS,
  DEFAULT_MAX_SECONDARY_ATTEMPTS,
  type FetchLike,
  GITHUB_API_BASE,
  GITHUB_API_VERSION,
  GITHUB_GRAPHQL_URL,
  GITHUB_USER_AGENT,
  GitHubHttp,
  type HttpClientOptions,
  type HttpOutcome,
  type HttpRequestSpec,
  isGitHubApiUrl,
  type ParsedRateLimitHeaders,
} from "./http";
export {
  DEFAULT_CONTRIBUTOR_LIMIT,
  DEFAULT_ISSUES_PER_PAGE,
  DEFAULT_SEARCH_PER_PAGE,
  DEFAULT_TIMELINE_MAX_PAGES,
  DEFAULT_TIMELINE_PER_PAGE,
  type DetectRevertOptions,
  type GetFileContentOptions,
  isRevertPullRequest,
  type ListContributorsOptions,
  type ListOpenIssuesOptions,
  MAX_SEARCH_QUERY_LENGTH,
  MAX_TIMELINE_MAX_PAGES,
  RestApi,
  type RevertPullRequestMatcherInput,
  type SearchRepositoriesOptions,
  type SearchSort,
} from "./rest";
export { err, ok, type Result } from "./result";
export {
  DEFAULT_SEARCH_REQUESTS_PER_MINUTE,
  SearchLimiter,
  type SearchLimiterOptions,
  type SearchSlot,
} from "./search-limiter";
export {
  type AcquireResult,
  type RateLimitResource,
  type RateLimitSnapshot,
  type TokenLease,
  TokenPool,
  type TokenPoolOptions,
} from "./token-pool";
export type {
  BatchRepoStatsItem,
  ClosingIssueRef,
  ContributorFacts,
  DirectoryEntryFacts,
  FileEntryFacts,
  FileFacts,
  GetFileContentResult,
  GetReadmeResult,
  GetRepoResult,
  IssueFacts,
  IssueStateFacts,
  IssuesPageResult,
  ListContributorsResult,
  MergedPrFacts,
  MergedPrRepositoryFacts,
  PullRequestStateFacts,
  RepoFacts,
  RepoLanguageFacts,
  RepoOverview,
  RevertDetectionFacts,
  SearchRepositoriesResult,
  TestsTouched,
  UserMergedPullRequestsResult,
} from "./types";
