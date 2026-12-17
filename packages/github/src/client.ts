import { type ETagStore, InMemoryETagStore } from "./etag-store";
import { GraphqlApi, type GraphqlApiOptions } from "./graphql";
import { type FetchLike, GitHubHttp, type HttpClientOptions } from "./http";
import { RestApi } from "./rest";
import { SearchLimiter } from "./search-limiter";
import type { TokenPool } from "./token-pool";

export interface GitHubClientOptions {
  /** Tokens from GITHUB_TOKENS via @osquest/config. Never log or persist them. */
  readonly tokens: readonly string[];
  readonly fetch?: FetchLike;
  readonly now?: () => Date;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly random?: () => number;
  /** Defaults to an in-memory validator store; worker will later back this with http_cache. */
  readonly etagStore?: ETagStore;
  /** Defaults to a per-token 30 requests/minute limiter. */
  readonly searchLimiter?: SearchLimiter;
  readonly timeoutMs?: number;
  readonly maxAttempts?: number;
  readonly maxSecondaryAttempts?: number;
  readonly maxRedirects?: number;
  readonly quotaPolicy?: "fail" | "wait";
  readonly waitForSearchSlot?: boolean;
  readonly userAgent?: string;
  readonly apiVersion?: string;
  readonly maxBatchEstimatedCost?: number;
}

export interface GitHubClient {
  readonly http: GitHubHttp;
  readonly rest: RestApi;
  readonly graphql: GraphqlApi;
  readonly pool: TokenPool;
  readonly etagStore: ETagStore;
  readonly searchLimiter: SearchLimiter;
}

function defaultFetch(input: string, init?: RequestInit): Promise<Response> {
  return globalThis.fetch(input, init);
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/**
 * Wires the token pool, HTTP layer, REST/GraphQL helpers, ETag store and search
 * limiter. Dependencies are injectable for tests; production uses Node's fetch,
 * timers and Math.random unless overridden.
 */
export function createGitHubClient(options: GitHubClientOptions): GitHubClient {
  const now = options.now ?? (() => new Date());
  const sleep = options.sleep ?? defaultSleep;
  const random = options.random ?? (() => Math.random());
  const fetchImpl = options.fetch ?? defaultFetch;
  const etagStore = options.etagStore ?? new InMemoryETagStore();
  const searchLimiter = options.searchLimiter ?? new SearchLimiter({ now });

  const httpOptions: HttpClientOptions = {
    tokens: options.tokens,
    fetch: fetchImpl,
    now,
    sleep,
    random,
    etagStore,
    searchLimiter,
    ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
    ...(options.maxAttempts !== undefined ? { maxAttempts: options.maxAttempts } : {}),
    ...(options.maxSecondaryAttempts !== undefined
      ? { maxSecondaryAttempts: options.maxSecondaryAttempts }
      : {}),
    ...(options.maxRedirects !== undefined ? { maxRedirects: options.maxRedirects } : {}),
    ...(options.quotaPolicy !== undefined ? { quotaPolicy: options.quotaPolicy } : {}),
    ...(options.waitForSearchSlot !== undefined
      ? { waitForSearchSlot: options.waitForSearchSlot }
      : {}),
    ...(options.userAgent !== undefined ? { userAgent: options.userAgent } : {}),
    ...(options.apiVersion !== undefined ? { apiVersion: options.apiVersion } : {}),
  };
  const http = new GitHubHttp(httpOptions);
  const graphqlOptions: GraphqlApiOptions = {
    now,
    ...(options.maxBatchEstimatedCost !== undefined
      ? { maxBatchEstimatedCost: options.maxBatchEstimatedCost }
      : {}),
  };
  return {
    http,
    rest: new RestApi(http),
    graphql: new GraphqlApi(http, graphqlOptions),
    pool: http.pool,
    etagStore,
    searchLimiter,
  };
}
