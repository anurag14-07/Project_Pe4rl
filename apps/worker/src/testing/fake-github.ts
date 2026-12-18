import type {
  ContributorFacts,
  FileEntryFacts,
  GetFileContentResult,
  GetReadmeResult,
  GetRepoResult,
  IssueFacts,
  IssuesPageResult,
  ListContributorsResult,
  RepoFacts,
  SearchRepositoriesResult,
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
  quota: QuotaSnapshot | null = { limit: 5000, remaining: 4999 };

  #key(owner: string, repo: string): string {
    return `${owner}/${repo}`.toLowerCase();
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

  coreQuota(): QuotaSnapshot | null {
    return this.quota;
  }
}
