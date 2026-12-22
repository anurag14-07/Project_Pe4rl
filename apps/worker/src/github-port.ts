import type {
  DetectRevertOptions,
  GetFileContentOptions,
  GetFileContentResult,
  GetReadmeResult,
  GetRepoResult,
  GitHubClient,
  GitHubError,
  IssueStateFacts,
  IssuesPageResult,
  ListContributorsResult,
  PullRequestStateFacts,
  Result,
  RevertDetectionFacts,
  SearchRepositoriesOptions,
  SearchRepositoriesResult,
  UserMergedPullRequestsOptions,
  UserMergedPullRequestsResult,
} from "@osquest/github";

export interface QuotaSnapshot {
  readonly limit: number | null;
  readonly remaining: number | null;
}

/** The slice of @osquest/github the worker uses. Real and fake implementations share it. */
export interface GitHubPort {
  getRepo(owner: string, repo: string): Promise<GetRepoResult>;
  searchRepositories(
    query: string,
    options?: SearchRepositoriesOptions,
  ): Promise<SearchRepositoriesResult>;
  listContributors(
    owner: string,
    repo: string,
    options?: { readonly limit?: number },
  ): Promise<ListContributorsResult>;
  getFileContent(
    owner: string,
    repo: string,
    path: string,
    options?: GetFileContentOptions,
  ): Promise<GetFileContentResult>;
  getReadme(owner: string, repo: string, options?: GetFileContentOptions): Promise<GetReadmeResult>;
  issuesPage(
    owner: string,
    repo: string,
    cursor: string | null,
    options?: { readonly pageSize?: number },
  ): Promise<IssuesPageResult>;
  /** Public merged PRs authored by `login`, merged at/after options.mergedSince. */
  userMergedPullRequests(
    login: string,
    options: UserMergedPullRequestsOptions,
  ): Promise<UserMergedPullRequestsResult>;
  getPullRequestState(
    owner: string,
    repo: string,
    pullNumber: number,
  ): Promise<PullRequestStateFacts>;
  getIssueState(owner: string, repo: string, issueNumber: number): Promise<IssueStateFacts>;
  detectRevertPullRequest(
    owner: string,
    repo: string,
    pullRequestNumber: number,
    options?: DetectRevertOptions,
  ): Promise<RevertDetectionFacts>;
  coreQuota(): QuotaSnapshot | null;
}

/** Internal: the GitHub call returned a typed error (never carries tokens). */
export class GitHubCallError extends Error {
  readonly githubError: GitHubError;
  constructor(githubError: GitHubError) {
    super(`${githubError.kind}: ${githubError.message}`);
    this.name = "GitHubCallError";
    this.githubError = githubError;
  }
  get kind(): GitHubError["kind"] {
    return this.githubError.kind;
  }
}

/**
 * Internal: primary/secondary rate limit. Carries the reset time so the boss
 * layer can defer the job instead of retrying immediately. Never a token.
 */
export class RateLimitedSignal extends Error {
  readonly resetAt: Date;
  readonly resource: string;
  constructor(resetAt: Date, resource: string, message: string) {
    super(message);
    this.name = "RateLimitedSignal";
    this.resetAt = resetAt;
    this.resource = resource;
  }
}

export function isNotFound(error: unknown): boolean {
  return error instanceof GitHubCallError && error.kind === "not_found";
}

/** True when GitHub answered with a typed 403 (private or forbidden repo). */
export function isForbidden(error: unknown): boolean {
  return error instanceof GitHubCallError && error.kind === "forbidden";
}

function unwrap<T>(result: Result<T, GitHubError>): T {
  if (result.ok) {
    return result.value;
  }
  const error = result.error;
  if (error.kind === "rate_limited") {
    throw new RateLimitedSignal(error.resetAt, error.resource, error.message);
  }
  if (error.kind === "secondary_rate_limited") {
    throw new RateLimitedSignal(error.retryAt, "secondary", error.message);
  }
  throw new GitHubCallError(error);
}

export class RealGitHubAdapter implements GitHubPort {
  readonly #client: GitHubClient;
  constructor(client: GitHubClient) {
    this.#client = client;
  }
  async getRepo(owner: string, repo: string): Promise<GetRepoResult> {
    return unwrap(await this.#client.rest.getRepo(owner, repo));
  }
  async searchRepositories(
    query: string,
    options?: SearchRepositoriesOptions,
  ): Promise<SearchRepositoriesResult> {
    return unwrap(await this.#client.rest.searchRepositories(query, options));
  }
  async listContributors(
    owner: string,
    repo: string,
    options?: { readonly limit?: number },
  ): Promise<ListContributorsResult> {
    return unwrap(await this.#client.rest.listContributors(owner, repo, options));
  }
  async getFileContent(
    owner: string,
    repo: string,
    path: string,
    options?: GetFileContentOptions,
  ): Promise<GetFileContentResult> {
    return unwrap(await this.#client.rest.getFileContent(owner, repo, path, options));
  }
  async getReadme(
    owner: string,
    repo: string,
    options?: GetFileContentOptions,
  ): Promise<GetReadmeResult> {
    return unwrap(await this.#client.rest.getReadme(owner, repo, options));
  }
  async issuesPage(
    owner: string,
    repo: string,
    cursor: string | null,
    options?: { readonly pageSize?: number },
  ): Promise<IssuesPageResult> {
    return unwrap(await this.#client.graphql.issuesPage(owner, repo, cursor, options));
  }
  async userMergedPullRequests(
    login: string,
    options: UserMergedPullRequestsOptions,
  ): Promise<UserMergedPullRequestsResult> {
    return unwrap(await this.#client.graphql.userMergedPullRequests(login, options));
  }
  async getPullRequestState(
    owner: string,
    repo: string,
    pullNumber: number,
  ): Promise<PullRequestStateFacts> {
    return unwrap(await this.#client.rest.getPullRequestState(owner, repo, pullNumber));
  }
  async getIssueState(owner: string, repo: string, issueNumber: number): Promise<IssueStateFacts> {
    return unwrap(await this.#client.rest.getIssueState(owner, repo, issueNumber));
  }
  async detectRevertPullRequest(
    owner: string,
    repo: string,
    pullRequestNumber: number,
    options?: DetectRevertOptions,
  ): Promise<RevertDetectionFacts> {
    return unwrap(
      await this.#client.rest.detectRevertPullRequest(owner, repo, pullRequestNumber, options),
    );
  }
  coreQuota(): QuotaSnapshot | null {
    const snap = this.#client.pool.snapshot(0, "core");
    if (snap === null) {
      return null;
    }
    return { limit: snap.limit, remaining: snap.remaining };
  }
}

export interface JobStats {
  itemsProcessed: number;
  apiCalls: number;
  notModifiedHits: number;
  errors: Array<{ repoId?: string; kind: string; message: string }>;
  [key: string]: unknown;
}

export function emptyStats(): JobStats {
  return { itemsProcessed: 0, apiCalls: 0, notModifiedHits: 0, errors: [] };
}

function countNotModified(stats: JobStats, value: unknown): void {
  if (
    value !== null &&
    typeof value === "object" &&
    "notModified" in value &&
    (value as { notModified: unknown }).notModified === true
  ) {
    stats.notModifiedHits += 1;
  }
}

/** Counts every helper invocation (and 304s) into the running job stats. */
export function countingPort(port: GitHubPort, stats: JobStats): GitHubPort {
  const wrap =
    <Args extends unknown[], ResultValue>(
      fn: (...args: Args) => Promise<ResultValue>,
    ): ((...args: Args) => Promise<ResultValue>) =>
    async (...args: Args): Promise<ResultValue> => {
      stats.apiCalls += 1;
      const value = await fn(...args);
      countNotModified(stats, value);
      return value;
    };
  return {
    getRepo: wrap((owner: string, repo: string) => port.getRepo(owner, repo)),
    searchRepositories: wrap((query: string, options?: SearchRepositoriesOptions) =>
      port.searchRepositories(query, options),
    ),
    listContributors: wrap((owner: string, repo: string, options?: { readonly limit?: number }) =>
      port.listContributors(owner, repo, options),
    ),
    getFileContent: wrap(
      (owner: string, repo: string, path: string, options?: GetFileContentOptions) =>
        port.getFileContent(owner, repo, path, options),
    ),
    getReadme: wrap((owner: string, repo: string, options?: GetFileContentOptions) =>
      port.getReadme(owner, repo, options),
    ),
    issuesPage: wrap(
      (owner: string, repo: string, cursor: string | null, options?: { pageSize?: number }) =>
        port.issuesPage(owner, repo, cursor, options),
    ),
    userMergedPullRequests: wrap((login: string, options: UserMergedPullRequestsOptions) =>
      port.userMergedPullRequests(login, options),
    ),
    getPullRequestState: wrap((owner: string, repo: string, pullNumber: number) =>
      port.getPullRequestState(owner, repo, pullNumber),
    ),
    getIssueState: wrap((owner: string, repo: string, issueNumber: number) =>
      port.getIssueState(owner, repo, issueNumber),
    ),
    detectRevertPullRequest: wrap(
      (owner: string, repo: string, pullRequestNumber: number, options?: DetectRevertOptions) =>
        port.detectRevertPullRequest(owner, repo, pullRequestNumber, options),
    ),
    coreQuota: () => port.coreQuota(),
  };
}
