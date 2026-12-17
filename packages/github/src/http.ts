import type { GitHubError } from "./errors";
import type { ETagStore } from "./etag-store";
import { conditionalRequestKey } from "./etag-store";
import { err, ok, type Result } from "./result";
import type { SearchLimiter } from "./search-limiter";
import { type RateLimitResource, type TokenLease, TokenPool } from "./token-pool";

export const GITHUB_API_BASE = "https://api.github.com";
export const GITHUB_API_VERSION = "2022-11-28";
export const GITHUB_GRAPHQL_URL = `${GITHUB_API_BASE}/graphql`;
export const GITHUB_USER_AGENT = "osquest-worker";
export const DEFAULT_HTTP_TIMEOUT_MS = 15_000;
export const DEFAULT_MAX_ATTEMPTS = 3;
export const DEFAULT_MAX_SECONDARY_ATTEMPTS = 3;
export const DEFAULT_MAX_REDIRECTS = 5;
export const BASE_RETRY_DELAY_MS = 250;
export const SECONDARY_DEFAULT_WAIT_MS = 60_000;
export const MAX_SECONDARY_WAIT_MS = 15 * 60_000;
export const MAX_WAIT_CYCLES = 3;

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface HttpClientOptions {
  readonly tokens: readonly string[] | TokenPool;
  readonly fetch: FetchLike;
  readonly now: () => Date;
  readonly sleep: (ms: number) => Promise<void>;
  readonly random: () => number;
  readonly etagStore?: ETagStore;
  readonly searchLimiter?: SearchLimiter;
  readonly timeoutMs?: number;
  readonly maxAttempts?: number;
  readonly maxSecondaryAttempts?: number;
  readonly maxRedirects?: number;
  /** What to do when every token's primary quota is exhausted. Defaults to fail. */
  readonly quotaPolicy?: "fail" | "wait";
  /** Whether a blocked search limiter sleeps until a slot opens. Defaults to true. */
  readonly waitForSearchSlot?: boolean;
  readonly userAgent?: string;
  readonly apiVersion?: string;
}

export type HttpQueryValue = string | number | boolean | undefined;

export interface HttpRequestSpec {
  readonly method: "GET" | "POST";
  readonly url: string;
  readonly resource: RateLimitResource;
  readonly query?: Readonly<Record<string, HttpQueryValue>>;
  readonly body?: unknown;
  readonly conditional?: boolean;
  readonly headers?: Readonly<Record<string, string>>;
  /** Test seam only; production helpers always use the default api.github.com URL. */
  readonly allowNonGitHubBase?: boolean;
}

export interface HttpOutcome {
  readonly status: number;
  readonly headers: Headers;
  readonly body: unknown;
  readonly rawText: string;
  readonly finalUrl: string;
  readonly tokenIndex: number;
  readonly notModified: boolean;
  readonly rateLimit: ParsedRateLimitHeaders;
}

export interface ParsedRateLimitHeaders {
  readonly limit: number | null;
  readonly remaining: number | null;
  readonly resetAt: Date | null;
  readonly resourceHeader: string | null;
}

type SendResult =
  | {
      readonly kind: "response";
      readonly response: Response;
      readonly finalUrl: string;
      readonly rawText: string;
      readonly body: unknown;
    }
  | { readonly kind: "network"; readonly causeCode: string }
  | { readonly kind: "redirect_refused"; readonly status: number; readonly host: string }
  | { readonly kind: "too_many_redirects"; readonly status: number };

export function isGitHubApiUrl(value: string | URL): boolean {
  try {
    const url = typeof value === "string" ? new URL(value) : value;
    return url.protocol === "https:" && url.hostname === "api.github.com" && url.port === "";
  } catch {
    return false;
  }
}

export function buildUrl(base: string, query?: Readonly<Record<string, HttpQueryValue>>): string {
  const url = new URL(base);
  if (query !== undefined) {
    for (const [key, value] of Object.entries(query)) {
      if (value !== undefined) {
        url.searchParams.set(key, String(value));
      }
    }
  }
  return url.toString();
}

function parseIntHeader(headers: Headers, name: string): number | null {
  const raw = headers.get(name);
  if (raw === null || raw.trim().length === 0) {
    return null;
  }
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 ? Math.trunc(value) : null;
}

export function parseRateLimitHeaders(headers: Headers, _now: Date): ParsedRateLimitHeaders {
  const limit = parseIntHeader(headers, "x-ratelimit-limit");
  const remaining = parseIntHeader(headers, "x-ratelimit-remaining");
  const resetSeconds = parseIntHeader(headers, "x-ratelimit-reset");
  const resetAt = resetSeconds !== null ? new Date(resetSeconds * 1000) : null;
  return {
    limit,
    remaining,
    resetAt,
    resourceHeader: headers.get("x-ratelimit-resource"),
  };
}

/** Parses retry-after as delta-seconds or an HTTP-date. Returns seconds or null. */
export function parseRetryAfterSeconds(headers: Headers, now: Date): number | null {
  const raw = headers.get("retry-after");
  if (raw === null || raw.trim().length === 0) {
    return null;
  }
  const trimmed = raw.trim();
  if (/^\d+$/.test(trimmed)) {
    return Number(trimmed);
  }
  const date = Date.parse(trimmed);
  if (Number.isNaN(date)) {
    return null;
  }
  return Math.max(0, Math.ceil((date - now.getTime()) / 1000));
}

function extractMessage(body: unknown, rawText: string): string {
  if (body !== null && typeof body === "object" && "message" in body) {
    const message = (body as { readonly message?: unknown }).message;
    if (typeof message === "string") {
      return message.slice(0, 300);
    }
  }
  if (rawText.length > 0 && rawText.length <= 300) {
    return rawText;
  }
  return "";
}

function parseBody(rawText: string): unknown {
  if (rawText.length === 0) {
    return null;
  }
  try {
    return JSON.parse(rawText) as unknown;
  } catch {
    return rawText;
  }
}

function isRedirectStatus(status: number): boolean {
  return status === 301 || status === 302 || status === 303 || status === 307 || status === 308;
}

function isRetryableStatus(status: number): boolean {
  return status >= 500 && status <= 599;
}

function waitMsUntil(target: Date, now: Date): number {
  return Math.max(0, target.getTime() - now.getTime());
}

function jitteredDelay(baseMs: number, failureNumber: number, random: () => number): number {
  const exponential = baseMs * 2 ** Math.max(0, failureNumber - 1);
  const jitter = 0.5 + random() * 0.5;
  return Math.round(exponential * jitter);
}

export class GitHubHttp {
  readonly #pool: TokenPool;
  readonly #fetch: FetchLike;
  readonly #now: () => Date;
  readonly #sleep: (ms: number) => Promise<void>;
  readonly #random: () => number;
  readonly #etagStore: ETagStore | undefined;
  readonly #searchLimiter: SearchLimiter | undefined;
  readonly #timeoutMs: number;
  readonly #maxAttempts: number;
  readonly #maxSecondaryAttempts: number;
  readonly #maxRedirects: number;
  readonly #quotaPolicy: "fail" | "wait";
  readonly #waitForSearchSlot: boolean;
  readonly #userAgent: string;
  readonly #apiVersion: string;

  constructor(options: HttpClientOptions) {
    this.#pool =
      options.tokens instanceof TokenPool
        ? options.tokens
        : new TokenPool(options.tokens, { now: options.now });
    this.#fetch = options.fetch;
    this.#now = options.now;
    this.#sleep = options.sleep;
    this.#random = options.random;
    this.#etagStore = options.etagStore;
    this.#searchLimiter = options.searchLimiter;
    this.#timeoutMs = options.timeoutMs ?? DEFAULT_HTTP_TIMEOUT_MS;
    this.#maxAttempts = Math.max(1, options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS);
    this.#maxSecondaryAttempts = Math.max(
      0,
      options.maxSecondaryAttempts ?? DEFAULT_MAX_SECONDARY_ATTEMPTS,
    );
    this.#maxRedirects = Math.max(0, options.maxRedirects ?? DEFAULT_MAX_REDIRECTS);
    this.#quotaPolicy = options.quotaPolicy ?? "fail";
    this.#waitForSearchSlot = options.waitForSearchSlot ?? true;
    this.#userAgent = options.userAgent ?? GITHUB_USER_AGENT;
    this.#apiVersion = options.apiVersion ?? GITHUB_API_VERSION;
  }

  get pool(): TokenPool {
    return this.#pool;
  }

  async request(spec: HttpRequestSpec): Promise<Result<HttpOutcome, GitHubError>> {
    const fullUrl = buildUrl(spec.url, spec.query);
    if (spec.allowNonGitHubBase !== true && !isGitHubApiUrl(fullUrl)) {
      return err(
        this.#forbidden(
          spec.method,
          fullUrl,
          null,
          0,
          "Refusing to send credentials to a non-GitHub URL",
        ),
      );
    }

    const conditionalKey = conditionalRequestKey(spec.method, fullUrl);
    const conditionalHeaders = await this.#loadConditionalHeaders(spec, conditionalKey);

    let transientFailures = 0;
    let secondaryFailures = 0;
    let rateLimitRotations = 0;
    const maxRateLimitRotations = this.#pool.size + 2;

    while (true) {
      const leaseResult = await this.#selectLease(spec.resource, spec.method, fullUrl);
      if (!leaseResult.ok) {
        return err(leaseResult.error);
      }
      const lease = leaseResult.value;

      const send = await this.#sendWithRedirects(spec, fullUrl, lease, conditionalHeaders);
      if (send.kind === "network") {
        transientFailures += 1;
        if (transientFailures >= this.#maxAttempts) {
          return err(
            this.#transient(
              spec.method,
              fullUrl,
              null,
              null,
              `GitHub request failed after ${transientFailures} attempt(s): ${send.causeCode}`,
              send.causeCode,
            ),
          );
        }
        await this.#sleep(jitteredDelay(BASE_RETRY_DELAY_MS, transientFailures, this.#random));
        continue;
      }
      if (send.kind === "redirect_refused") {
        return err(
          this.#forbidden(
            spec.method,
            fullUrl,
            null,
            send.status,
            `Refusing to follow redirect to non-GitHub host ${send.host}`,
          ),
        );
      }
      if (send.kind === "too_many_redirects") {
        return err(
          this.#transient(
            spec.method,
            fullUrl,
            null,
            send.status,
            `Too many redirects (more than ${this.#maxRedirects})`,
            "too_many_redirects",
          ),
        );
      }

      const { response, finalUrl, rawText, body } = send;
      const status = response.status;
      const requestId = response.headers.get("x-github-request-id");
      const rateLimit = parseRateLimitHeaders(response.headers, this.#now());
      this.#applyRateLimit(lease, rateLimit);
      const retryAfterSeconds = parseRetryAfterSeconds(response.headers, this.#now());
      const outcome: HttpOutcome = {
        status,
        headers: response.headers,
        body,
        rawText,
        finalUrl,
        tokenIndex: lease.tokenIndex,
        notModified: status === 304,
        rateLimit,
      };

      if (status === 304) {
        await this.#refreshValidator(spec, conditionalKey, response.headers);
        return ok(outcome);
      }

      if (status === 204) {
        return ok(outcome);
      }

      if (status === 403 || status === 429) {
        const isPrimary = rateLimit.remaining === 0 && rateLimit.resetAt !== null;
        if (isPrimary && rateLimit.resetAt !== null) {
          this.#pool.markRateLimited(lease.tokenIndex, lease.resource, rateLimit.resetAt);
          rateLimitRotations += 1;
          if (rateLimitRotations > maxRateLimitRotations) {
            return err(
              this.#rateLimited(
                spec.method,
                fullUrl,
                requestId,
                status,
                rateLimit.resetAt,
                lease.resource,
              ),
            );
          }
          // Continue with another token (or wait/fail in #selectLease).
          continue;
        }

        const message = extractMessage(body, rawText);
        const looksSecondary =
          retryAfterSeconds !== null ||
          status === 429 ||
          /secondary|abuse|rate limit/i.test(message);
        if (looksSecondary) {
          const now = this.#now();
          const baseWaitMs =
            retryAfterSeconds !== null
              ? retryAfterSeconds * 1000
              : rateLimit.remaining === 0 && rateLimit.resetAt !== null
                ? waitMsUntil(rateLimit.resetAt, now)
                : SECONDARY_DEFAULT_WAIT_MS;
          const attemptFactor = 2 ** secondaryFailures;
          const waitMs = Math.min(MAX_SECONDARY_WAIT_MS, baseWaitMs * attemptFactor);
          if (secondaryFailures >= this.#maxSecondaryAttempts) {
            return err(
              this.#secondaryRateLimited(
                spec.method,
                fullUrl,
                requestId,
                status,
                new Date(now.getTime() + waitMs),
                retryAfterSeconds,
                message,
              ),
            );
          }
          secondaryFailures += 1;
          await this.#sleep(waitMs);
          continue;
        }

        return err(
          this.#forbidden(
            spec.method,
            fullUrl,
            requestId,
            status,
            message.length > 0 ? message : `GitHub returned ${status}`,
          ),
        );
      }

      if (status === 404 || status === 410) {
        const message = extractMessage(body, rawText);
        return err({
          kind: "not_found",
          retryable: false,
          status,
          method: spec.method,
          url: fullUrl,
          requestId,
          message: this.#pool.redact(message.length > 0 ? message : `GitHub returned ${status}`),
        });
      }

      if (isRetryableStatus(status)) {
        transientFailures += 1;
        if (transientFailures >= this.#maxAttempts) {
          const message = extractMessage(body, rawText);
          return err(
            this.#transient(
              spec.method,
              fullUrl,
              requestId,
              status,
              message.length > 0
                ? message
                : `GitHub returned ${status} after ${transientFailures} attempt(s)`,
              null,
            ),
          );
        }
        const waitMs =
          retryAfterSeconds !== null
            ? retryAfterSeconds * 1000
            : jitteredDelay(BASE_RETRY_DELAY_MS, transientFailures, this.#random);
        await this.#sleep(waitMs);
        continue;
      }

      if (status >= 200 && status < 300) {
        await this.#storeValidator(spec, conditionalKey, response.headers);
        return ok(outcome);
      }

      const message = extractMessage(body, rawText);
      return err(
        this.#forbidden(
          spec.method,
          fullUrl,
          requestId,
          status,
          message.length > 0 ? message : `GitHub returned ${status}`,
        ),
      );
    }
  }

  async #selectLease(
    resource: RateLimitResource,
    method: string,
    url: string,
  ): Promise<Result<TokenLease, GitHubError>> {
    let quotaWaitCycles = 0;
    let searchWaitCycles = 0;

    while (true) {
      if (resource !== "search") {
        const acquired = this.#pool.acquire(resource);
        if (acquired.ok) {
          return ok(acquired.lease);
        }
        if (this.#quotaPolicy === "wait" && quotaWaitCycles < MAX_WAIT_CYCLES) {
          const waitMs = waitMsUntil(acquired.resetAt, this.#now());
          quotaWaitCycles += 1;
          await this.#sleep(waitMs);
          continue;
        }
        return err(
          this.#rateLimited(
            method,
            url,
            null,
            acquired.resource === "graphql" ? 200 : 403,
            acquired.resetAt,
            acquired.resource,
            "All GitHub tokens are rate limited",
          ),
        );
      }

      let earliestSlot: Date | null = null;
      let poolResetAt: Date | null = null;
      for (let attempt = 0; attempt < this.#pool.size; attempt += 1) {
        const acquired = this.#pool.acquire("search");
        if (!acquired.ok) {
          poolResetAt = acquired.resetAt;
          break;
        }
        if (this.#searchLimiter === undefined) {
          return ok(acquired.lease);
        }
        const slot = this.#searchLimiter.tryAcquire(acquired.lease.tokenIndex);
        if (slot.allowed) {
          return ok(acquired.lease);
        }
        if (earliestSlot === null || slot.waitUntil.getTime() < earliestSlot.getTime()) {
          earliestSlot = slot.waitUntil;
        }
      }

      if (earliestSlot !== null) {
        if (this.#waitForSearchSlot && searchWaitCycles < MAX_WAIT_CYCLES) {
          searchWaitCycles += 1;
          await this.#sleep(waitMsUntil(earliestSlot, this.#now()));
          continue;
        }
        return err(
          this.#rateLimited(
            method,
            url,
            null,
            429,
            earliestSlot,
            "search",
            "Search request limiter is full",
          ),
        );
      }

      const resetAt = poolResetAt ?? new Date(this.#now().getTime());
      if (this.#quotaPolicy === "wait" && quotaWaitCycles < MAX_WAIT_CYCLES) {
        quotaWaitCycles += 1;
        await this.#sleep(waitMsUntil(resetAt, this.#now()));
        continue;
      }
      return err(
        this.#rateLimited(
          method,
          url,
          null,
          403,
          resetAt,
          "search",
          "All GitHub tokens are rate limited",
        ),
      );
    }
  }

  async #sendWithRedirects(
    spec: HttpRequestSpec,
    initialUrl: string,
    lease: TokenLease,
    conditionalHeaders: Readonly<Record<string, string>>,
  ): Promise<SendResult> {
    let currentUrl = initialUrl;
    let method: "GET" | "POST" = spec.method;
    let bodyText = spec.body === undefined ? undefined : JSON.stringify(spec.body);
    let redirectCount = 0;

    while (true) {
      const headers: Record<string, string> = {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${lease.token}`,
        "User-Agent": this.#userAgent,
        "X-GitHub-Api-Version": this.#apiVersion,
        ...conditionalHeaders,
      };
      if (spec.headers !== undefined) {
        for (const [key, value] of Object.entries(spec.headers)) {
          headers[key] = value;
        }
      }
      if (bodyText !== undefined) {
        headers["Content-Type"] = "application/json";
      }

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this.#timeoutMs);
      let response: Response;
      try {
        const init: RequestInit = {
          method,
          headers,
          redirect: "manual",
          signal: controller.signal,
        };
        if (bodyText !== undefined) {
          init.body = bodyText;
        }
        response = await this.#fetch(currentUrl, init);
      } catch (error) {
        clearTimeout(timer);
        const isAbort =
          error instanceof Error && (error.name === "AbortError" || controller.signal.aborted);
        return { kind: "network", causeCode: isAbort ? "timeout" : "network_error" };
      } finally {
        clearTimeout(timer);
      }

      if (isRedirectStatus(response.status)) {
        const location = response.headers.get("location");
        if (location !== null) {
          if (redirectCount >= this.#maxRedirects) {
            return { kind: "too_many_redirects", status: response.status };
          }
          let next: URL;
          try {
            next = new URL(location, currentUrl);
          } catch {
            return { kind: "redirect_refused", status: response.status, host: "invalid" };
          }
          if (!isGitHubApiUrl(next)) {
            return { kind: "redirect_refused", status: response.status, host: next.host };
          }
          currentUrl = next.toString();
          redirectCount += 1;
          if (response.status === 303 || method === "POST") {
            method = "GET";
            bodyText = undefined;
          }
          continue;
        }
      }

      let rawText = "";
      if (response.status !== 304 && response.status !== 204) {
        try {
          rawText = await response.text();
        } catch (error) {
          const isAbort =
            error instanceof Error && (error.name === "AbortError" || controller.signal.aborted);
          return { kind: "network", causeCode: isAbort ? "timeout" : "body_read_error" };
        }
      }
      return {
        kind: "response",
        response,
        finalUrl: currentUrl,
        rawText,
        body: parseBody(rawText),
      };
    }
  }

  #applyRateLimit(lease: TokenLease, parsed: ParsedRateLimitHeaders): void {
    if (parsed.limit === null && parsed.remaining === null && parsed.resetAt === null) {
      return;
    }
    this.#pool.update(lease.tokenIndex, lease.resource, {
      limit: parsed.limit,
      remaining: parsed.remaining,
      resetAt: parsed.resetAt,
      fetchedAt: this.#now(),
    });
  }

  async #loadConditionalHeaders(
    spec: HttpRequestSpec,
    key: string,
  ): Promise<Record<string, string>> {
    if (spec.conditional !== true || spec.method !== "GET" || this.#etagStore === undefined) {
      return {};
    }
    try {
      const validator = await this.#etagStore.get(key);
      if (validator === undefined) {
        return {};
      }
      const headers: Record<string, string> = {};
      if (validator.etag !== null) {
        headers["If-None-Match"] = validator.etag;
      }
      if (validator.lastModified !== null) {
        headers["If-Modified-Since"] = validator.lastModified;
      }
      return headers;
    } catch {
      // Cache failures must not fail the GitHub request; proceed unconditionally.
      return {};
    }
  }

  async #storeValidator(spec: HttpRequestSpec, key: string, headers: Headers): Promise<void> {
    if (spec.conditional !== true || spec.method !== "GET" || this.#etagStore === undefined) {
      return;
    }
    const etag = headers.get("etag");
    const lastModified = headers.get("last-modified");
    if (etag === null && lastModified === null) {
      return;
    }
    try {
      await this.#etagStore.set(key, {
        etag,
        lastModified,
        bodyHash: null,
        fetchedAt: this.#now(),
      });
    } catch {
      // Validator storage is best-effort.
    }
  }

  async #refreshValidator(spec: HttpRequestSpec, key: string, headers: Headers): Promise<void> {
    if (spec.conditional !== true || spec.method !== "GET" || this.#etagStore === undefined) {
      return;
    }
    try {
      const existing = await this.#etagStore.get(key);
      await this.#etagStore.set(key, {
        etag: headers.get("etag") ?? existing?.etag ?? null,
        lastModified: headers.get("last-modified") ?? existing?.lastModified ?? null,
        bodyHash: existing?.bodyHash ?? null,
        fetchedAt: this.#now(),
      });
    } catch {
      // Validator refresh is best-effort.
    }
  }

  #forbidden(
    method: string,
    url: string,
    requestId: string | null,
    status: number,
    message: string,
  ): GitHubError {
    return {
      kind: "forbidden",
      retryable: false,
      status,
      method,
      url,
      requestId,
      message: this.#pool.redact(message),
    };
  }

  #transient(
    method: string,
    url: string,
    requestId: string | null,
    status: number | null,
    message: string,
    causeCode: string | null,
  ): GitHubError {
    return {
      kind: "transient",
      retryable: true,
      status,
      method,
      url,
      requestId,
      message: this.#pool.redact(message),
      causeCode,
    };
  }

  #rateLimited(
    method: string,
    url: string,
    requestId: string | null,
    status: number,
    resetAt: Date,
    resource: string,
    message = "GitHub rate limit exhausted",
  ): GitHubError {
    return {
      kind: "rate_limited",
      retryable: true,
      status,
      method,
      url,
      requestId,
      message: this.#pool.redact(message),
      resetAt,
      resource,
    };
  }

  #secondaryRateLimited(
    method: string,
    url: string,
    requestId: string | null,
    status: number,
    retryAt: Date,
    retryAfterSeconds: number | null,
    message: string,
  ): GitHubError {
    return {
      kind: "secondary_rate_limited",
      retryable: true,
      status,
      method,
      url,
      requestId,
      message: this.#pool.redact(
        message.length > 0 ? message : "GitHub secondary rate limit exceeded",
      ),
      retryAt,
      retryAfterSeconds,
    };
  }
}
