import { z } from "zod";
import type { GitHubError } from "./errors";
import { GITHUB_GRAPHQL_URL, type GitHubHttp, type HttpOutcome } from "./http";
import {
  normalizeGraphqlIssue,
  normalizeGraphqlLanguages,
  normalizeGraphqlMergedPr,
  normalizeGraphqlRepo,
} from "./normalizers";
import {
  BATCH_REPO_STATS_ALIAS_LIMIT,
  buildBatchRepoStatsQuery,
  ISSUES_PAGE_QUERY,
  REPO_OVERVIEW_QUERY,
  USER_MERGED_PULL_REQUESTS_QUERY,
} from "./queries";
import { err, ok, type Result } from "./result";
import { buildSchemaMismatchError, type SchemaErrorContext } from "./schema-error";
import {
  type GqlError,
  type GqlRateLimit,
  type GqlUserMergedPrsData,
  gqlBatchEnvelopeDataSchema,
  gqlEnvelopeSchema,
  gqlIssuesPageDataSchema,
  gqlRateLimitSchema,
  gqlRepoOverviewDataSchema,
  gqlRepositoryBaseSchema,
  gqlUserMergedPrsDataSchema,
} from "./schemas/graphql";
import type {
  BatchRepoStatsItem,
  IssuesPageResult,
  MergedPrFacts,
  RepoOverview,
  UserMergedPullRequestsResult,
} from "./types";

export const DEFAULT_ISSUES_PAGE_SIZE = 50;
export const DEFAULT_PR_PAGE_SIZE = 50;
export const DEFAULT_MAX_PR_PAGES = 10;
export const DEFAULT_MAX_BATCH_ESTIMATED_COST = 100;
/** Docs don't state an exact point cost for node(id:) aliases; assume >= 1 point each. */
export const INITIAL_ESTIMATED_POINTS_PER_ALIAS = 1;
export const MAX_BATCH_ALIASES_PER_REQUEST = BATCH_REPO_STATS_ALIAS_LIMIT;

export interface GraphqlApiOptions {
  readonly now: () => Date;
  readonly maxBatchEstimatedCost?: number;
}

export interface IssuesPageOptions {
  readonly pageSize?: number;
}

export interface UserMergedPullRequestsOptions {
  /** Only PRs merged at or after this time are returned; stops paging once a full page is older. */
  readonly mergedSince: Date;
  readonly cursor?: string | null;
  /** Maximum pages fetched in this call. When hit, truncated=true and nextCursor is set. */
  readonly maxPages?: number;
  readonly pageSize?: number;
}

export interface BatchRepoStatsOptions {
  readonly maxEstimatedCost?: number;
}

const issuesPageOptionsSchema = z.object({
  pageSize: z.number().int().min(1).max(100).optional(),
});

const userMergedPrOptionsSchema = z.object({
  mergedSince: z.date().refine((value) => !Number.isNaN(value.getTime()), {
    message: "mergedSince must be a valid date",
  }),
  cursor: z.string().min(1).nullable().optional(),
  maxPages: z.number().int().min(1).optional(),
  pageSize: z.number().int().min(1).max(100).optional(),
});

const batchIdsSchema = z.array(z.string().min(1));

const batchOptionsSchema = z.object({
  maxEstimatedCost: z.number().int().min(1).optional(),
});

interface GraphqlCall {
  readonly data: unknown;
  readonly errors: readonly GqlError[];
  readonly outcome: HttpOutcome;
}

type GqlMergedPrUser = NonNullable<GqlUserMergedPrsData["user"]>;

function requestIdOf(outcome: HttpOutcome): string | null {
  return outcome.headers.get("x-github-request-id");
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

/** GraphQL helpers. Every query response is zod-validated and normalized. */
export class GraphqlApi {
  readonly #http: GitHubHttp;
  readonly #now: () => Date;
  readonly #maxBatchEstimatedCost: number;
  #batchCostPerAlias: number;

  constructor(http: GitHubHttp, options: GraphqlApiOptions) {
    this.#http = http;
    this.#now = options.now;
    this.#maxBatchEstimatedCost = options.maxBatchEstimatedCost ?? DEFAULT_MAX_BATCH_ESTIMATED_COST;
    this.#batchCostPerAlias = INITIAL_ESTIMATED_POINTS_PER_ALIAS;
  }

  async repoOverview(owner: string, name: string): Promise<Result<RepoOverview, GitHubError>> {
    const call = await this.#execute(REPO_OVERVIEW_QUERY, { owner, name });
    if (!call.ok) {
      return err(call.error);
    }
    const { data, errors, outcome } = call.value;
    if (errors.length > 0) {
      const fallback = this.#tryRateLimit(data, outcome.tokenIndex);
      return err(this.#mapGraphqlError(errors[0] as GqlError, outcome, fallback));
    }
    const parsed = this.#validate(gqlRepoOverviewDataSchema, data, outcome);
    if (!parsed.ok) {
      return err(parsed.error);
    }
    this.#applyRateLimit(outcome.tokenIndex, parsed.value.rateLimit);
    const repository = parsed.value.repository;
    if (repository === null) {
      return err(this.#notFound(outcome, "Repository not found"));
    }
    return ok({
      repo: normalizeGraphqlRepo(repository),
      languages: normalizeGraphqlLanguages(repository),
      licenseName: repository.licenseInfo?.name ?? null,
      openIssueCount: repository.issues.totalCount,
    });
  }

  async issuesPage(
    owner: string,
    name: string,
    cursor: string | null = null,
    options: IssuesPageOptions = {},
  ): Promise<Result<IssuesPageResult, GitHubError>> {
    const parsedOptions = issuesPageOptionsSchema.safeParse(options);
    if (!parsedOptions.success) {
      return err(inputError("POST", GITHUB_GRAPHQL_URL, "Invalid issues page options"));
    }
    const pageSize = parsedOptions.data.pageSize ?? DEFAULT_ISSUES_PAGE_SIZE;
    const variables: Record<string, string | number> = { owner, name, first: pageSize };
    if (cursor !== null) {
      variables.after = cursor;
    }
    const call = await this.#execute(ISSUES_PAGE_QUERY, variables);
    if (!call.ok) {
      return err(call.error);
    }
    const { data, errors, outcome } = call.value;
    if (errors.length > 0) {
      const fallback = this.#tryRateLimit(data, outcome.tokenIndex);
      return err(this.#mapGraphqlError(errors[0] as GqlError, outcome, fallback));
    }
    const parsed = this.#validate(gqlIssuesPageDataSchema, data, outcome);
    if (!parsed.ok) {
      return err(parsed.error);
    }
    this.#applyRateLimit(outcome.tokenIndex, parsed.value.rateLimit);
    if (parsed.value.repository === null) {
      return err(this.#notFound(outcome, "Repository not found"));
    }
    const connection = parsed.value.repository.issues;
    const issues = connection.nodes
      .filter((node): node is NonNullable<typeof node> => node !== null)
      .map(normalizeGraphqlIssue);
    return ok({
      issues,
      hasNextPage: connection.pageInfo.hasNextPage,
      nextCursor: connection.pageInfo.endCursor,
    });
  }

  async userMergedPullRequests(
    login: string,
    options: UserMergedPullRequestsOptions,
  ): Promise<Result<UserMergedPullRequestsResult, GitHubError>> {
    const parsedOptions = userMergedPrOptionsSchema.safeParse(options);
    if (!parsedOptions.success) {
      return err(
        inputError(
          "POST",
          GITHUB_GRAPHQL_URL,
          parsedOptions.error.issues[0]?.message ?? "Invalid merged PR options",
        ),
      );
    }
    const mergedSince = parsedOptions.data.mergedSince;
    const mergedSinceMs = mergedSince.getTime();
    const maxPages = parsedOptions.data.maxPages ?? DEFAULT_MAX_PR_PAGES;
    const pageSize = parsedOptions.data.pageSize ?? DEFAULT_PR_PAGE_SIZE;

    const pullRequests: MergedPrFacts[] = [];
    let cursor = parsedOptions.data.cursor ?? null;
    let pagesFetched = 0;
    let truncated = false;
    let nextCursor: string | null = null;

    while (pagesFetched < maxPages) {
      const page = await this.#fetchMergedPrPage(login, cursor, pageSize);
      if (!page.ok) {
        return err(page.error);
      }
      pagesFetched += 1;
      const connection = page.value.user.pullRequests;
      const nodes = connection.nodes.filter(
        (node): node is NonNullable<typeof node> => node !== null,
      );
      for (const node of nodes) {
        if (node.mergedAt.getTime() >= mergedSinceMs) {
          pullRequests.push(normalizeGraphqlMergedPr(node));
        }
      }

      const pageInfo = connection.pageInfo;
      if (!pageInfo.hasNextPage) {
        nextCursor = null;
        truncated = false;
        break;
      }
      // Results are ordered by UPDATED_AT, not mergedAt. A PR merged before the
      // cutoff can be updated recently, so keep paging until a full page's
      // updatedAt is older than the cutoff: mergedAt <= updatedAt < mergedSince.
      const fullPageOlder =
        nodes.length === pageSize &&
        nodes.length > 0 &&
        nodes.every((node) => node.updatedAt.getTime() < mergedSinceMs);
      if (fullPageOlder) {
        nextCursor = null;
        truncated = false;
        break;
      }
      if (pagesFetched >= maxPages) {
        truncated = true;
        nextCursor = pageInfo.endCursor;
        break;
      }
      if (pageInfo.endCursor === null) {
        truncated = true;
        nextCursor = null;
        break;
      }
      cursor = pageInfo.endCursor;
    }

    return ok({ pullRequests, truncated, nextCursor, pagesFetched });
  }

  async batchRepoStats(
    ids: readonly string[],
    options: BatchRepoStatsOptions = {},
  ): Promise<Result<readonly BatchRepoStatsItem[], GitHubError>> {
    const parsedIds = batchIdsSchema.safeParse(ids);
    if (!parsedIds.success) {
      return err(inputError("POST", GITHUB_GRAPHQL_URL, "Invalid repository node ids"));
    }
    const parsedOptions = batchOptionsSchema.safeParse(options);
    if (!parsedOptions.success) {
      return err(inputError("POST", GITHUB_GRAPHQL_URL, "Invalid batch options"));
    }
    const maxEstimatedCost = parsedOptions.data.maxEstimatedCost ?? this.#maxBatchEstimatedCost;
    const allIds = parsedIds.data;
    const items: BatchRepoStatsItem[] = [];
    let index = 0;

    while (index < allIds.length) {
      const remaining = allIds.length - index;
      const hardCap = Math.min(remaining, MAX_BATCH_ALIASES_PER_REQUEST);
      const maxByCost = Math.max(1, Math.floor(maxEstimatedCost / this.#batchCostPerAlias));
      const chunkSize = Math.max(1, Math.min(hardCap, maxByCost));
      const chunk = allIds.slice(index, index + chunkSize);
      const query = buildBatchRepoStatsQuery(chunk.length);
      const variables: Record<string, string> = {};
      chunk.forEach((id, aliasIndex) => {
        variables[`id${aliasIndex}`] = id;
      });

      const call = await this.#execute(query, variables);
      if (!call.ok) {
        return err(call.error);
      }
      const { data, errors, outcome } = call.value;
      const aliases = chunk.map((_, aliasIndex) => `r${aliasIndex}`);
      const aliasSet = new Set(aliases);
      const fatalErrors = errors.filter((error) => {
        const firstPath = error.path?.[0];
        return !(typeof firstPath === "string" && aliasSet.has(firstPath));
      });
      if (fatalErrors.length > 0) {
        const fallback = this.#tryRateLimit(data, outcome.tokenIndex);
        return err(this.#mapGraphqlError(fatalErrors[0] as GqlError, outcome, fallback));
      }
      if (data === null || data === undefined) {
        if (errors.length > 0) {
          return err(this.#mapGraphqlError(errors[0] as GqlError, outcome, null));
        }
        return err(this.#missingDataError(outcome, "data"));
      }
      const parsedData = gqlBatchEnvelopeDataSchema.safeParse(data);
      if (!parsedData.success) {
        return err(this.#schemaMismatch(outcome, parsedData.error));
      }
      const rateLimit = parsedData.data.rateLimit;
      this.#applyRateLimit(outcome.tokenIndex, rateLimit);
      // Reconcile the estimate with actual rateLimit.cost from this response.
      if (chunk.length > 0) {
        this.#batchCostPerAlias = Math.max(0.01, rateLimit.cost / chunk.length);
      }

      for (let aliasIndex = 0; aliasIndex < chunk.length; aliasIndex += 1) {
        const nodeId = chunk[aliasIndex];
        if (nodeId === undefined) {
          continue;
        }
        const alias = `r${aliasIndex}`;
        const aliasErrors = errors.filter((error) => error.path?.[0] === alias);
        if (aliasErrors.length > 0) {
          items.push({
            nodeId,
            repo: null,
            error: this.#mapGraphqlError(aliasErrors[0] as GqlError, outcome, rateLimit),
          });
          continue;
        }
        const rawRepo = parsedData.data[alias];
        if (rawRepo === null) {
          items.push({
            nodeId,
            repo: null,
            error: this.#notFound(outcome, "Repository node not found"),
          });
          continue;
        }
        if (rawRepo === undefined) {
          items.push({
            nodeId,
            repo: null,
            error: this.#missingDataError(outcome, alias),
          });
          continue;
        }
        const parsedRepo = gqlRepositoryBaseSchema.safeParse(rawRepo);
        if (!parsedRepo.success) {
          items.push({
            nodeId,
            repo: null,
            error: this.#schemaMismatch(outcome, parsedRepo.error),
          });
          continue;
        }
        items.push({ nodeId, repo: normalizeGraphqlRepo(parsedRepo.data), error: null });
      }
      index += chunk.length;
    }

    return ok(items);
  }

  async #fetchMergedPrPage(
    login: string,
    cursor: string | null,
    pageSize: number,
  ): Promise<Result<{ readonly user: GqlMergedPrUser }, GitHubError>> {
    const variables: Record<string, string | number> = { login, first: pageSize };
    if (cursor !== null) {
      variables.after = cursor;
    }
    const call = await this.#execute(USER_MERGED_PULL_REQUESTS_QUERY, variables);
    if (!call.ok) {
      return err(call.error);
    }
    const { data, errors, outcome } = call.value;
    if (errors.length > 0) {
      const fallback = this.#tryRateLimit(data, outcome.tokenIndex);
      return err(this.#mapGraphqlError(errors[0] as GqlError, outcome, fallback));
    }
    const parsed = this.#validate(gqlUserMergedPrsDataSchema, data, outcome);
    if (!parsed.ok) {
      return err(parsed.error);
    }
    this.#applyRateLimit(outcome.tokenIndex, parsed.value.rateLimit);
    if (parsed.value.user === null) {
      return err(this.#notFound(outcome, "GitHub user not found"));
    }
    return ok({ user: parsed.value.user });
  }

  async #execute(
    query: string,
    variables: Readonly<Record<string, unknown>>,
  ): Promise<Result<GraphqlCall, GitHubError>> {
    const response = await this.#http.request({
      method: "POST",
      url: GITHUB_GRAPHQL_URL,
      resource: "graphql",
      body: { query, variables },
    });
    if (!response.ok) {
      return err(response.error);
    }
    const outcome = response.value;
    const envelope = gqlEnvelopeSchema.safeParse(outcome.body);
    if (!envelope.success) {
      return err(this.#schemaMismatch(outcome, envelope.error));
    }
    return ok({
      data: envelope.data.data === undefined ? null : envelope.data.data,
      errors: envelope.data.errors ?? [],
      outcome,
    });
  }

  #validate<TSchema extends z.ZodType>(
    schema: TSchema,
    data: unknown,
    outcome: HttpOutcome,
  ): Result<z.output<TSchema>, GitHubError> {
    const parsed = schema.safeParse(data);
    if (!parsed.success) {
      return err(this.#schemaMismatch(outcome, parsed.error));
    }
    return ok(parsed.data);
  }

  #applyRateLimit(tokenIndex: number, rateLimit: GqlRateLimit): void {
    this.#http.pool.update(tokenIndex, "graphql", {
      limit: rateLimit.limit,
      remaining: rateLimit.remaining,
      resetAt: rateLimit.resetAt,
      fetchedAt: this.#now(),
      cost: rateLimit.cost,
    });
  }

  #tryRateLimit(data: unknown, tokenIndex: number): GqlRateLimit | null {
    if (data === null || typeof data !== "object" || Array.isArray(data)) {
      return null;
    }
    const rateLimitRaw = (data as { readonly rateLimit?: unknown }).rateLimit;
    const parsed = gqlRateLimitSchema.safeParse(rateLimitRaw);
    if (!parsed.success) {
      return null;
    }
    this.#applyRateLimit(tokenIndex, parsed.data);
    return parsed.data;
  }

  #mapGraphqlError(
    error: GqlError,
    outcome: HttpOutcome,
    fallbackRateLimit: GqlRateLimit | null,
  ): GitHubError {
    const base = {
      method: "POST",
      url: GITHUB_GRAPHQL_URL,
      requestId: requestIdOf(outcome),
      message: this.#http.pool.redact(error.message),
    };
    const type = error.type ?? "";
    if (type === "NOT_FOUND") {
      return { ...base, kind: "not_found", retryable: false, status: 404 };
    }
    if (type === "FORBIDDEN") {
      return { ...base, kind: "forbidden", retryable: false, status: 403 };
    }
    if (type === "RATE_LIMITED") {
      if (/secondary/i.test(error.message)) {
        return {
          ...base,
          kind: "secondary_rate_limited",
          retryable: true,
          status: 429,
          retryAt: new Date(this.#now().getTime() + 60_000),
          retryAfterSeconds: null,
        };
      }
      return {
        ...base,
        kind: "rate_limited",
        retryable: true,
        status: 429,
        resetAt: fallbackRateLimit?.resetAt ?? new Date(this.#now().getTime() + 60_000),
        resource: "graphql",
      };
    }
    if (
      /Field .* doesn't exist|Cannot query field|Unknown field|Expected type/i.test(error.message)
    ) {
      return {
        ...base,
        kind: "schema_mismatch",
        retryable: false,
        status: outcome.status,
        issues: [error.message],
      };
    }
    return {
      ...base,
      kind: "transient",
      retryable: true,
      status: outcome.status,
      causeCode: error.type ?? "graphql_error",
    };
  }

  #schemaMismatch(outcome: HttpOutcome, error: z.ZodError): GitHubError {
    const context: SchemaErrorContext = {
      method: "POST",
      url: GITHUB_GRAPHQL_URL,
      status: outcome.status,
      requestId: requestIdOf(outcome),
    };
    return buildSchemaMismatchError(context, error);
  }

  #missingDataError(outcome: HttpOutcome, field: string): GitHubError {
    return {
      kind: "schema_mismatch",
      retryable: false,
      status: outcome.status,
      method: "POST",
      url: GITHUB_GRAPHQL_URL,
      requestId: requestIdOf(outcome),
      message: "GitHub GraphQL response did not match the expected schema",
      issues: [`${field}: missing from response`],
    };
  }

  #notFound(outcome: HttpOutcome, message: string): GitHubError {
    return {
      kind: "not_found",
      retryable: false,
      status: 404,
      method: "POST",
      url: GITHUB_GRAPHQL_URL,
      requestId: requestIdOf(outcome),
      message: this.#http.pool.redact(message),
    };
  }
}
