import type {
  ContributorFacts,
  FileEntryFacts,
  GetFileContentResult,
  GetReadmeResult,
  GetRepoResult,
  IssueFacts,
  IssueStateFacts,
  IssuesPageResult,
  ListContributorsResult,
  MergedPrFacts,
  PullRequestStateFacts,
  RepoFacts,
  RevertDetectionFacts,
  SearchRepositoriesResult,
  UserMergedPullRequestsResult,
} from "@osquest/github";
import {
  GitHubCallError,
  type GitHubPort,
  type QuotaSnapshot,
  RateLimitedSignal,
} from "../github-port";

export function notFoundCallError(): GitHubCallError {
  return new GitHubCallError({
    kind: "not_found",
    retryable: false,
    status: 404,
    method: "GET",
    url: "https://api.github.com/repos/fake/fake",
    requestId: null,
    message: "Not Found",
  });
}

export function rateLimitedSignal(resetAt = new Date(Date.now() + 3600_000)): RateLimitedSignal {
  return new RateLimitedSignal(resetAt, "core", "API rate limit exceeded");
}

export function makeRepoFacts(overrides: Partial<RepoFacts> = {}): RepoFacts {
  const owner = overrides.owner ?? "octocat";
  const name = overrides.name ?? "Hello-World";
  return {
    githubId: 1296269n,
    nodeId: "R_kgDOFake",
    owner,
    name,
    fullName: `${owner}/${name}`,
    description: "A fake repo",
    primaryLanguage: "TypeScript",
    topics: ["cli"],
    licenseSpdx: "MIT",
    stars: 100,
    forks: 10,
    openIssuesCount: 5,
    pushedAt: new Date("2026-12-10T00:00:00Z"),
    createdAt: new Date("2024-01-15T00:00:00Z"),
    updatedAt: new Date("2026-12-10T00:00:00Z"),
    defaultBranch: "main",
    isArchived: false,
    isFork: false,
    isEmpty: false,
    visibility: "public",
    ...overrides,
  };
}

export function makeIssueFacts(overrides: Partial<IssueFacts> = {}): IssueFacts {
  return {
    githubId: 9001n,
    nodeId: "I_kwDOFake",
    number: 101,
    title: "Fake issue",
    bodyExcerpt: "x".repeat(120),
    mentionedFilesCount: 0,
    state: "open",
    labels: ["good first issue"],
    commentsCount: 0,
    authorLogin: "alice",
    githubCreatedAt: new Date("2026-12-01T00:00:00Z"),
    githubUpdatedAt: new Date("2026-12-10T00:00:00Z"),
    ...overrides,
  };
}

export function makeContributor(login: string, contributions = 10): ContributorFacts {
  return {
    githubId: 1n,
    nodeId: `U_${login}`,
    login,
    contributions,
    avatarUrl: null,
    htmlUrl: null,
  };
}

export function makeMergedPrFacts(overrides: Partial<MergedPrFacts> = {}): MergedPrFacts {
  const repoFullName = overrides.repository?.fullName ?? "octocat/Hello-World";
  const slash = repoFullName.indexOf("/");
  const ownerLogin = slash === -1 ? repoFullName : repoFullName.slice(0, slash);
  const name = slash === -1 ? "Hello-World" : repoFullName.slice(slash + 1);
  const number = overrides.number ?? 12;
  return {
    nodeId: `PR_kwDOFake${number}`,
    number,
    title: `PR #${number}`,
    url: `https://github.com/${repoFullName}/pull/${number}`,
    authorLogin: "alice",
    mergedAt: new Date("2026-12-10T10:00:00Z"),
    mergedByLogin: "maintainer",
    additions: 20,
    deletions: 5,
    changedFiles: 2,
    repository: {
      githubId: 1296269n,
      nodeId: "R_kgDOFake",
      databaseId: 1296269,
      fullName: repoFullName,
      ownerLogin,
      name,
    },
    closingIssues: [],
    testsTouched: "yes",
    filesTruncated: false,
    updatedAt: new Date("2026-12-10T10:00:00Z"),
    ...overrides,
  };
}

export function makeMergedPrsResult(
  pullRequests: readonly MergedPrFacts[],
): UserMergedPullRequestsResult {
  return { pullRequests, truncated: false, nextCursor: null, pagesFetched: 1 };
}

export function makePullRequestState(
  overrides: Partial<PullRequestStateFacts> = {},
): PullRequestStateFacts {
  const number = overrides.number ?? 12;
  return {
    number,
    nodeId: overrides.nodeId ?? `PR_kwDOFake${number}`,
    url: overrides.url ?? `https://github.com/octocat/Hello-World/pull/${number}`,
    state: "closed",
    merged: true,
    mergedAt: new Date("2026-12-10T10:00:00Z"),
    ...overrides,
  };
}

export function makeIssueState(overrides: Partial<IssueStateFacts> = {}): IssueStateFacts {
  return {
    number: overrides.number ?? 101,
    state: "closed",
    stateReason: "completed",
    ...overrides,
  };
}

export function makeRevertDetection(
  overrides: Partial<RevertDetectionFacts> = {},
): RevertDetectionFacts {
  return {
    reverted: false,
    revertPrNumber: null,
    revertPrUrl: null,
    truncated: false,
    ...overrides,
  };
}

export function fileEntry(path: string, content: string | null): FileEntryFacts {
  return {
    kind: "file",
    file: {
      path,
      name: path.split("/").pop() ?? path,
      sha: "abc",
      size: content?.length ?? 0,
      encoding: content === null ? "none" : "utf-8",
      content,
      truncated: false,
      htmlUrl: null,
      downloadUrl: null,
    },
  };
}

type RepoLookup = RepoFacts | Error | GetRepoResult;

export class FakeGitHub implements GitHubPort {
  readonly calls: string[] = [];
  repos = new Map<string, RepoLookup>();
  searchItems: RepoFacts[] = [];
  searchImpl: ((query: string, page: number) => Promise<SearchRepositoriesResult>) | null = null;
  contributors = new Map<string, ContributorFacts[] | { notModified: true } | Error>();
  files = new Map<string, FileEntryFacts | Error>();
  readmes = new Map<string, string | Error | { notModified: true }>();
  issuePages = new Map<string, Array<IssuesPageResult | Error>>();
  /** Keyed by lowercased login. Missing logins return an empty result. */
  mergedPullRequests = new Map<string, UserMergedPullRequestsResult | Error>();
  /** Keyed by `owner/repo#number` lowercased. Missing keys throw notFound. */
  pullRequestStates = new Map<string, PullRequestStateFacts | Error>();
  /** Keyed by `owner/repo#number` lowercased. Missing keys throw notFound. */
  issueStates = new Map<string, IssueStateFacts | Error>();
  /** Keyed by `owner/repo#number` lowercased. Missing keys mean not reverted. */
  revertDetections = new Map<string, RevertDetectionFacts | Error>();
  quota: QuotaSnapshot | null = { limit: 5000, remaining: 4999 };

  #key(owner: string, repo: string): string {
    return `${owner}/${repo}`.toLowerCase();
  }

  #numberKey(owner: string, repo: string, number: number): string {
    return `${this.#key(owner, repo)}#${number}`;
  }

  async getRepo(owner: string, repo: string): Promise<GetRepoResult> {
    this.calls.push(`getRepo:${owner}/${repo}`);
    const found = this.repos.get(this.#key(owner, repo));
    if (found === undefined) throw notFoundCallError();
    if (found instanceof Error) throw found;
    if ("notModified" in found) return found;
    return { notModified: false, repo: found, renamedFrom: null };
  }

  async searchRepositories(
    query: string,
    options?: { perPage?: number; page?: number },
  ): Promise<SearchRepositoriesResult> {
    const page = options?.page ?? 1;
    this.calls.push(`search:${query}:${page}`);
    if (this.searchImpl !== null) {
      return this.searchImpl(query, page);
    }
    const perPage = options?.perPage ?? 100;
    const start = (page - 1) * perPage;
    return {
      totalCount: this.searchItems.length,
      incompleteResults: false,
      items: this.searchItems.slice(start, start + perPage),
    };
  }

  async listContributors(owner: string, repo: string): Promise<ListContributorsResult> {
    this.calls.push(`contributors:${owner}/${repo}`);
    const found = this.contributors.get(this.#key(owner, repo));
    if (found === undefined) return { notModified: false, contributors: [] };
    if (found instanceof Error) throw found;
    if ("notModified" in found) return found;
    return { notModified: false, contributors: found };
  }

  async getFileContent(owner: string, repo: string, path: string): Promise<GetFileContentResult> {
    this.calls.push(`file:${owner}/${repo}:${path}`);
    const found = this.files.get(`${this.#key(owner, repo)}:${path}`);
    if (found === undefined) throw notFoundCallError();
    if (found instanceof Error) throw found;
    return { notModified: false, entry: found };
  }

  async getReadme(
    owner: string,
    repo: string,
    options?: { maxChars?: number },
  ): Promise<GetReadmeResult> {
    this.calls.push(`readme:${owner}/${repo}`);
    const found = this.readmes.get(this.#key(owner, repo));
    if (found === undefined) throw notFoundCallError();
    if (found instanceof Error) throw found;
    if (typeof found === "object") return found;
    const content = options?.maxChars !== undefined ? found.slice(0, options.maxChars) : found;
    return {
      notModified: false,
      file: {
        path: "README.md",
        name: "README.md",
        sha: "abc",
        size: found.length,
        encoding: "utf-8",
        content,
        truncated: false,
        htmlUrl: null,
        downloadUrl: null,
      },
    };
  }

  async issuesPage(owner: string, repo: string): Promise<IssuesPageResult> {
    this.calls.push(`issuesPage:${owner}/${repo}`);
    const pages = this.issuePages.get(this.#key(owner, repo));
    const first = pages?.shift();
    if (pages === undefined || first === undefined) {
      throw notFoundCallError();
    }
    if (first instanceof Error) throw first;
    return first;
  }

  async userMergedPullRequests(
    login: string,
    _options: {
      readonly mergedSince: Date;
      readonly maxPages?: number;
      readonly pageSize?: number;
    },
  ): Promise<UserMergedPullRequestsResult> {
    this.calls.push(`userMergedPullRequests:${login}`);
    const found = this.mergedPullRequests.get(login.toLowerCase());
    if (found === undefined) return makeMergedPrsResult([]);
    if (found instanceof Error) throw found;
    return found;
  }

  async getPullRequestState(
    owner: string,
    repo: string,
    pullNumber: number,
  ): Promise<PullRequestStateFacts> {
    this.calls.push(`getPullRequestState:${owner}/${repo}#${pullNumber}`);
    const found = this.pullRequestStates.get(this.#numberKey(owner, repo, pullNumber));
    if (found === undefined) throw notFoundCallError();
    if (found instanceof Error) throw found;
    return found;
  }

  async getIssueState(owner: string, repo: string, issueNumber: number): Promise<IssueStateFacts> {
    this.calls.push(`getIssueState:${owner}/${repo}#${issueNumber}`);
    const found = this.issueStates.get(this.#numberKey(owner, repo, issueNumber));
    if (found === undefined) throw notFoundCallError();
    if (found instanceof Error) throw found;
    return found;
  }

  async detectRevertPullRequest(
    owner: string,
    repo: string,
    pullRequestNumber: number,
    _options?: { readonly maxPages?: number; readonly perPage?: number },
  ): Promise<RevertDetectionFacts> {
    this.calls.push(`detectRevertPullRequest:${owner}/${repo}#${pullRequestNumber}`);
    const found = this.revertDetections.get(this.#numberKey(owner, repo, pullRequestNumber));
    if (found === undefined) return makeRevertDetection();
    if (found instanceof Error) throw found;
    return found;
  }

  coreQuota(): QuotaSnapshot | null {
    return this.quota;
  }
}
