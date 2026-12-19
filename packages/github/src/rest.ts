import { z } from "zod";
import type { GitHubError } from "./errors";
import { GITHUB_API_BASE, type GitHubHttp, isGitHubApiUrl } from "./http";
import {
  normalizeRestContributor,
  normalizeRestDirectory,
  normalizeRestFile,
  normalizeRestIssue,
  normalizeRestRepo,
} from "./normalizers";
import { err, ok, type Result } from "./result";
import { buildSchemaMismatchError } from "./schema-error";
import {
  type RestContributor,
  type RestFile,
  type RestIssue,
  type RestRepo,
  restContentSchema,
  restContributorsSchema,
  restFileSchema,
  restIssueStateSchema,
  restIssuesSchema,
  restPullRequestStateSchema,
  restRepoSchema,
  restSearchRepositoriesSchema,
  restTimelineSchema,
} from "./schemas/rest";
import type {
  ContributorFacts,
  GetFileContentResult,
  GetReadmeResult,
  GetRepoResult,
  IssueFacts,
  IssueStateFacts,
  ListContributorsResult,
  PullRequestStateFacts,
  RevertDetectionFacts,
  SearchRepositoriesResult,
} from "./types";

export const DEFAULT_CONTRIBUTOR_LIMIT = 10;
export const DEFAULT_ISSUES_PER_PAGE = 100;
export const DEFAULT_SEARCH_PER_PAGE = 30;
export const MAX_SEARCH_QUERY_LENGTH = 256;
export const MAX_SEARCH_BOOLEAN_OPERATORS = 5;
/** GitHub timelines can be long; 5 pages of 100 events covers ordinary PRs. */
export const DEFAULT_TIMELINE_MAX_PAGES = 5;
export const DEFAULT_TIMELINE_PER_PAGE = 100;
export const MAX_TIMELINE_MAX_PAGES = 20;

function encodePath(value: string): string {
  return encodeURIComponent(value);
}

function repoBase(owner: string, repo: string): string {
  return `${GITHUB_API_BASE}/repos/${encodePath(owner)}/${encodePath(repo)}`;
}

function encodeFilePath(filePath: string): string {
  return filePath
    .split("/")
    .filter((segment) => segment.length > 0)
    .map(encodePath)
    .join("/");
}

function requestIdOf(headers: Headers): string | null {
  return headers.get("x-github-request-id");
}

function parseWithSchema<TSchema extends z.ZodType>(
  schema: TSchema,
  body: unknown,
  context: {
    readonly method: string;
    readonly url: string;
    readonly status: number | null;
    readonly requestId: string | null;
  },
): Result<z.output<TSchema>, GitHubError> {
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    return err(buildSchemaMismatchError(context, parsed.error));
  }
  return ok(parsed.data);
}

function inputError(method: string, url: string, message: string): GitHubError {
  return {
    kind: "forbidden",
    retryable: false,
    status: 422,
    method,
    url,
    requestId: null,
    message,
  };
}

/** Extracts the rel="next" URL from a GitHub Link header. */
export function parseNextLink(linkHeader: string | null): string | null {
  if (linkHeader === null) {
    return null;
  }
  for (const part of linkHeader.split(",")) {
    const match = /<([^>]+)>\s*;\s*rel="?next"?/i.exec(part.trim());
    if (match?.[1] !== undefined) {
      return match[1];
    }
  }
  return null;
}

const searchQuerySchema = z
  .string()
  .trim()
  .min(1, { message: "Search query must not be empty" })
  .max(MAX_SEARCH_QUERY_LENGTH, {
    message: `Search query must be at most ${MAX_SEARCH_QUERY_LENGTH} characters`,
  })
  .refine(
    (value) => {
      const operators = value.match(/\b(AND|OR|NOT)\b/g);
      return (operators?.length ?? 0) <= MAX_SEARCH_BOOLEAN_OPERATORS;
    },
    { message: `Search query must use at most ${MAX_SEARCH_BOOLEAN_OPERATORS} boolean operators` },
  );

const searchOptionsSchema = z.object({
  sort: z.enum(["stars", "forks", "help-wanted-issues", "updated"]).optional(),
  order: z.enum(["asc", "desc"]).optional(),
  perPage: z.number().int().min(1).max(100).optional(),
  page: z.number().int().min(1).optional(),
});

export type SearchSort = "stars" | "forks" | "help-wanted-issues" | "updated";

export interface SearchRepositoriesOptions {
  readonly sort?: SearchSort;
  readonly order?: "asc" | "desc";
  readonly perPage?: number;
  readonly page?: number;
}

export interface ListContributorsOptions {
  readonly limit?: number;
}

export interface GetFileContentOptions {
  readonly ref?: string;
  readonly maxChars?: number;
}

export interface ListOpenIssuesOptions {
  readonly since?: Date;
  readonly perPage?: number;
}

export interface DetectRevertOptions {
  readonly maxPages?: number;
  readonly perPage?: number;
}

export interface RevertPullRequestMatcherInput {
  readonly owner: string;
  readonly repo: string;
  readonly pullRequestNumber: number;
  readonly title: string;
  readonly body: string | null;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Documented fallback for revert detection: GitHub has no "is reverted" API
 * flag. A merged cross-referenced PR counts as a revert when its title starts
 * with `Revert "` or its body contains `Reverts <owner>/<repo>#<n>` (or the
 * documented shorthand `Reverts #<n>`). Reversal cause is recorded as
 * `reverted` on the negative ledger row.
 */
export function isRevertPullRequest(input: RevertPullRequestMatcherInput): boolean {
  if (/^Revert\s+"/i.test(input.title.trim())) {
    return true;
  }
  if (input.body === null) {
    return false;
  }
  const qualified = `${escapeRegExp(input.owner)}/${escapeRegExp(input.repo)}#${input.pullRequestNumber}`;
  const shorthand = `#${input.pullRequestNumber}`;
  return new RegExp(`\\bReverts\\s+(?:${qualified}|${shorthand})(?![0-9])`, "i").test(input.body);
}

/** REST helpers. All responses are zod-validated and normalized. */
export class RestApi {
  readonly #http: GitHubHttp;

  constructor(http: GitHubHttp) {
    this.#http = http;
  }

  async getRepo(owner: string, repo: string): Promise<Result<GetRepoResult, GitHubError>> {
    const url = repoBase(owner, repo);
    const response = await this.#http.request({
      method: "GET",
      url,
      resource: "core",
      conditional: true,
    });
    if (!response.ok) {
      return err(response.error);
    }
    if (response.value.notModified) {
      return ok({ notModified: true });
    }
    const parsed = parseWithSchema(restRepoSchema, response.value.body, {
      method: "GET",
      url,
      status: response.value.status,
      requestId: requestIdOf(response.value.headers),
    });
    if (!parsed.ok) {
      return err(parsed.error);
    }
    const facts = normalizeRestRepo(parsed.value);
    const requested = `${owner}/${repo}`;
    const renamedFrom = facts.fullName.toLowerCase() === requested.toLowerCase() ? null : requested;
    return ok({ notModified: false, repo: facts, renamedFrom });
  }

  async listContributors(
    owner: string,
    repo: string,
    options: ListContributorsOptions = {},
  ): Promise<Result<ListContributorsResult, GitHubError>> {
    const baseUrl = `${repoBase(owner, repo)}/contributors`;
    const limit = options.limit ?? DEFAULT_CONTRIBUTOR_LIMIT;
    if (!Number.isInteger(limit) || limit < 1) {
      return err(inputError("GET", baseUrl, "Contributor limit must be a positive integer"));
    }

    const collected: ContributorFacts[] = [];
    let nextUrl: string | null = null;
    let remaining = limit;
    let page = 0;

    while (remaining > 0 && (page === 0 || nextUrl !== null)) {
      const perPage = Math.min(100, remaining);
      const url = page === 0 ? baseUrl : (nextUrl as string);
      const response = await this.#http.request({
        method: "GET",
        url,
        resource: "core",
        ...(page === 0 ? { query: { per_page: perPage }, conditional: true } : {}),
      });
      if (!response.ok) {
        return err(response.error);
      }
      if (page === 0 && response.value.notModified) {
        return ok({ notModified: true });
      }
      if (response.value.status === 204) {
        return ok({ notModified: false, contributors: [] });
      }
      const parsed = parseWithSchema(restContributorsSchema, response.value.body, {
        method: "GET",
        url,
        status: response.value.status,
        requestId: requestIdOf(response.value.headers),
      });
      if (!parsed.ok) {
        return err(parsed.error);
      }
      for (const contributor of parsed.value) {
        if (collected.length >= limit) {
          break;
        }
        collected.push(normalizeRestContributor(contributor));
      }
      remaining = limit - collected.length;
      nextUrl = parseNextLink(response.value.headers.get("link"));
      if (nextUrl !== null && !isGitHubApiUrl(nextUrl)) {
        return err(inputError("GET", url, "GitHub Link header pointed to a non-GitHub URL"));
      }
      page += 1;
    }

    return ok({ notModified: false, contributors: collected });
  }

  async getFileContent(
    owner: string,
    repo: string,
    filePath: string,
    options: GetFileContentOptions = {},
  ): Promise<Result<GetFileContentResult, GitHubError>> {
    const encodedPath = encodeFilePath(filePath);
    const url =
      encodedPath.length > 0
        ? `${repoBase(owner, repo)}/contents/${encodedPath}`
        : `${repoBase(owner, repo)}/contents`;
    const response = await this.#http.request({
      method: "GET",
      url,
      resource: "core",
      conditional: true,
      ...(options.ref !== undefined ? { query: { ref: options.ref } } : {}),
    });
    if (!response.ok) {
      return err(response.error);
    }
    if (response.value.notModified) {
      return ok({ notModified: true });
    }
    const parsed = parseWithSchema(restContentSchema, response.value.body, {
      method: "GET",
      url,
      status: response.value.status,
      requestId: requestIdOf(response.value.headers),
    });
    if (!parsed.ok) {
      return err(parsed.error);
    }
    if (Array.isArray(parsed.value)) {
      return ok({
        notModified: false,
        entry: { kind: "directory", entries: normalizeRestDirectory(parsed.value) },
      });
    }
    return ok({
      notModified: false,
      entry: { kind: "file", file: normalizeRestFile(parsed.value, options.maxChars) },
    });
  }

  async getReadme(
    owner: string,
    repo: string,
    options: GetFileContentOptions = {},
  ): Promise<Result<GetReadmeResult, GitHubError>> {
    const url = `${repoBase(owner, repo)}/readme`;
    const response = await this.#http.request({
      method: "GET",
      url,
      resource: "core",
      conditional: true,
      ...(options.ref !== undefined ? { query: { ref: options.ref } } : {}),
    });
    if (!response.ok) {
      return err(response.error);
    }
    if (response.value.notModified) {
      return ok({ notModified: true });
    }
    const parsed = parseWithSchema(restFileSchema, response.value.body, {
      method: "GET",
      url,
      status: response.value.status,
      requestId: requestIdOf(response.value.headers),
    });
    if (!parsed.ok) {
      return err(parsed.error);
    }
    return ok({
      notModified: false,
      file: normalizeRestFile(parsed.value, options.maxChars),
    });
  }

  async getPullRequestState(
    owner: string,
    repo: string,
    pullNumber: number,
  ): Promise<Result<PullRequestStateFacts, GitHubError>> {
    const url = `${repoBase(owner, repo)}/pulls/${pullNumber}`;
    if (!Number.isInteger(pullNumber) || pullNumber < 1) {
      return err(inputError("GET", url, "pullNumber must be a positive integer"));
    }
    const response = await this.#http.request({
      method: "GET",
      url,
      resource: "core",
    });
    if (!response.ok) {
      return err(response.error);
    }
    const parsed = parseWithSchema(restPullRequestStateSchema, response.value.body, {
      method: "GET",
      url,
      status: response.value.status,
      requestId: requestIdOf(response.value.headers),
    });
    if (!parsed.ok) {
      return err(parsed.error);
    }
    return ok({
      number: parsed.value.number,
      nodeId: parsed.value.node_id,
      url: parsed.value.html_url,
      state: parsed.value.state,
      merged: parsed.value.merged,
      mergedAt: parsed.value.merged_at,
    });
  }

  async getIssueState(
    owner: string,
    repo: string,
    issueNumber: number,
  ): Promise<Result<IssueStateFacts, GitHubError>> {
    const url = `${repoBase(owner, repo)}/issues/${issueNumber}`;
    if (!Number.isInteger(issueNumber) || issueNumber < 1) {
      return err(inputError("GET", url, "issueNumber must be a positive integer"));
    }
    const response = await this.#http.request({
      method: "GET",
      url,
      resource: "core",
    });
    if (!response.ok) {
      return err(response.error);
    }
    const parsed = parseWithSchema(restIssueStateSchema, response.value.body, {
      method: "GET",
      url,
      status: response.value.status,
      requestId: requestIdOf(response.value.headers),
    });
    if (!parsed.ok) {
      return err(parsed.error);
    }
    return ok({
      number: parsed.value.number,
      state: parsed.value.state,
      stateReason: parsed.value.state_reason ?? null,
    });
  }

  /**
   * Scan the timeline of a pull request (every PR is an issue) for a merged
   * cross-referenced pull request that reverts it. Pagination follows GitHub
   * Link headers up to `maxPages`; `truncated` reports a capped scan.
   */
  async detectRevertPullRequest(
    owner: string,
    repo: string,
    pullRequestNumber: number,
    options: DetectRevertOptions = {},
  ): Promise<Result<RevertDetectionFacts, GitHubError>> {
    const baseUrl = `${repoBase(owner, repo)}/issues/${pullRequestNumber}/timeline`;
    const maxPages = options.maxPages ?? DEFAULT_TIMELINE_MAX_PAGES;
    const perPage = options.perPage ?? DEFAULT_TIMELINE_PER_PAGE;
    if (!Number.isInteger(pullRequestNumber) || pullRequestNumber < 1) {
      return err(inputError("GET", baseUrl, "pullRequestNumber must be a positive integer"));
    }
    if (!Number.isInteger(maxPages) || maxPages < 1 || maxPages > MAX_TIMELINE_MAX_PAGES) {
      return err(
        inputError(
          "GET",
          baseUrl,
          `maxPages must be an integer between 1 and ${MAX_TIMELINE_MAX_PAGES}`,
        ),
      );
    }
    if (!Number.isInteger(perPage) || perPage < 1 || perPage > 100) {
      return err(inputError("GET", baseUrl, "perPage must be an integer between 1 and 100"));
    }

    const targetRepo = `${owner}/${repo}`.toLowerCase();
    let nextUrl: string | null = baseUrl;
    let page = 0;
    let truncated = false;
    while (nextUrl !== null) {
      if (page >= maxPages) {
        truncated = true;
        break;
      }
      const url = nextUrl;
      const response = await this.#http.request({
        method: "GET",
        url,
        resource: "core",
        ...(page === 0 ? { query: { per_page: perPage } } : {}),
      });
      if (!response.ok) {
        return err(response.error);
      }
      const parsed = parseWithSchema(restTimelineSchema, response.value.body, {
        method: "GET",
        url,
        status: response.value.status,
        requestId: requestIdOf(response.value.headers),
      });
      if (!parsed.ok) {
        return err(parsed.error);
      }
      for (const event of parsed.value) {
        if (event.event !== "cross-referenced") {
          continue;
        }
        const source = event.source?.issue;
        if (source === undefined) {
          continue;
        }
        const pullRequest = source.pull_request;
        if (pullRequest === undefined || pullRequest.merged_at === null) {
          continue;
        }
        if (source.number === pullRequestNumber) {
          continue;
        }
        const sourceRepo = source.repository?.full_name;
        if (sourceRepo !== undefined && sourceRepo.toLowerCase() !== targetRepo) {
          continue;
        }
        if (
          !isRevertPullRequest({
            owner,
            repo,
            pullRequestNumber,
            title: source.title,
            body: source.body ?? null,
          })
        ) {
          continue;
        }
        return ok({
          reverted: true,
          revertPrNumber: source.number,
          revertPrUrl: pullRequest.html_url ?? source.html_url,
          truncated: false,
        });
      }
      page += 1;
      nextUrl = parseNextLink(response.value.headers.get("link"));
      if (nextUrl !== null && !isGitHubApiUrl(nextUrl)) {
        return err(inputError("GET", url, "GitHub Link header pointed to a non-GitHub URL"));
      }
    }
    return ok({
      reverted: false,
      revertPrNumber: null,
      revertPrUrl: null,
      truncated,
    });
  }

  async listOpenIssues(
    owner: string,
    repo: string,
    options: ListOpenIssuesOptions = {},
  ): Promise<Result<readonly IssueFacts[], GitHubError>> {
    const url = `${repoBase(owner, repo)}/issues`;
    const perPage = options.perPage ?? DEFAULT_ISSUES_PER_PAGE;
    if (!Number.isInteger(perPage) || perPage < 1 || perPage > 100) {
      return err(inputError("GET", url, "perPage must be an integer between 1 and 100"));
    }
    if (options.since !== undefined && Number.isNaN(options.since.getTime())) {
      return err(inputError("GET", url, "since must be a valid date"));
    }

    const firstQuery: Record<string, string | number> = {
      state: "open",
      per_page: perPage,
    };
    if (options.since !== undefined) {
      firstQuery.since = options.since.toISOString();
    }

    const issues: IssueFacts[] = [];
    let nextUrl: string | null = url;
    let page = 0;
    while (nextUrl !== null) {
      const response = await this.#http.request({
        method: "GET",
        url: nextUrl,
        resource: "core",
        ...(page === 0 ? { query: firstQuery } : {}),
      });
      if (!response.ok) {
        return err(response.error);
      }
      const parsed = parseWithSchema(restIssuesSchema, response.value.body, {
        method: "GET",
        url: nextUrl,
        status: response.value.status,
        requestId: requestIdOf(response.value.headers),
      });
      if (!parsed.ok) {
        return err(parsed.error);
      }
      for (const item of parsed.value) {
        if (item.pull_request !== undefined) {
          continue;
        }
        issues.push(normalizeRestIssue(item));
      }
      nextUrl = parseNextLink(response.value.headers.get("link"));
      if (nextUrl !== null && !isGitHubApiUrl(nextUrl)) {
        return err(inputError("GET", url, "GitHub Link header pointed to a non-GitHub URL"));
      }
      page += 1;
    }
    return ok(issues);
  }

  async searchRepositories(
    query: string,
    options: SearchRepositoriesOptions = {},
  ): Promise<Result<SearchRepositoriesResult, GitHubError>> {
    const url = `${GITHUB_API_BASE}/search/repositories`;
    const parsedQuery = searchQuerySchema.safeParse(query);
    if (!parsedQuery.success) {
      return err(
        inputError("GET", url, parsedQuery.error.issues[0]?.message ?? "Invalid search query"),
      );
    }
    const parsedOptions = searchOptionsSchema.safeParse(options);
    if (!parsedOptions.success) {
      return err(inputError("GET", url, "Invalid search options"));
    }

    const response = await this.#http.request({
      method: "GET",
      url,
      resource: "search",
      query: {
        q: parsedQuery.data,
        sort: parsedOptions.data.sort,
        order: parsedOptions.data.order,
        per_page: parsedOptions.data.perPage ?? DEFAULT_SEARCH_PER_PAGE,
        page: parsedOptions.data.page ?? 1,
      },
    });
    if (!response.ok) {
      return err(response.error);
    }
    const parsed = parseWithSchema(restSearchRepositoriesSchema, response.value.body, {
      method: "GET",
      url,
      status: response.value.status,
      requestId: requestIdOf(response.value.headers),
    });
    if (!parsed.ok) {
      return err(parsed.error);
    }
    return ok({
      totalCount: parsed.value.total_count,
      incompleteResults: parsed.value.incomplete_results,
      items: parsed.value.items.map((item: RestRepo) => normalizeRestRepo(item)),
    });
  }
}

export type { RestContributor, RestFile, RestIssue, RestRepo };
