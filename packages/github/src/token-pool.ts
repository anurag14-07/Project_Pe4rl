export type RateLimitResource = "core" | "search" | "graphql";

export interface TokenLease {
  /** Bearer token for the request. Never include this in errors or logs. */
  readonly token: string;
  readonly tokenIndex: number;
  readonly resource: RateLimitResource;
}

export interface RateLimitSnapshot {
  readonly limit: number | null;
  readonly remaining: number | null;
  readonly resetAt: Date | null;
  readonly fetchedAt: Date;
  /** Actual GraphQL query cost from the last response, when reported. */
  readonly cost?: number | null;
}

export type AcquireResult =
  | { readonly ok: true; readonly lease: TokenLease }
  | { readonly ok: false; readonly resetAt: Date; readonly resource: RateLimitResource };

interface TokenBucket {
  limit: number | null;
  remaining: number | null;
  resetAt: Date | null;
  fetchedAt: Date | null;
  cost: number | null;
}

function isExhausted(bucket: TokenBucket, nowMs: number): boolean {
  if (bucket.remaining === null || bucket.remaining > 0) {
    return false;
  }
  return bucket.resetAt !== null && nowMs < bucket.resetAt.getTime();
}

function resetIfDue(bucket: TokenBucket, nowMs: number): void {
  if (bucket.resetAt === null || nowMs < bucket.resetAt.getTime()) {
    return;
  }
  // The reset window has passed; we no longer know the exact remaining quota.
  // Clear it so the next response refreshes the bucket from headers.
  bucket.remaining = bucket.limit;
  bucket.resetAt = null;
  bucket.fetchedAt = null;
}

export interface TokenPoolOptions {
  readonly now: () => Date;
}

/**
 * Round-robin pool over GITHUB_TOKENS with per-resource quota tracking.
 * Exhausted tokens (remaining <= 0 before reset) are skipped. Token values are
 * private and never appear in errors.
 */
export class TokenPool {
  readonly #tokens: readonly string[];
  readonly #now: () => Date;
  readonly #buckets: Map<RateLimitResource, TokenBucket[]>;
  readonly #cursors: Map<RateLimitResource, number>;

  constructor(tokens: readonly string[], options: TokenPoolOptions) {
    if (tokens.length === 0) {
      throw new Error("TokenPool requires at least one token");
    }
    this.#tokens = Object.freeze([...tokens]);
    this.#now = options.now;
    this.#buckets = new Map();
    this.#cursors = new Map();
  }

  get size(): number {
    return this.#tokens.length;
  }

  #bucketsFor(resource: RateLimitResource): TokenBucket[] {
    let buckets = this.#buckets.get(resource);
    if (buckets === undefined) {
      buckets = this.#tokens.map(() => ({
        limit: null,
        remaining: null,
        resetAt: null,
        fetchedAt: null,
        cost: null,
      }));
      this.#buckets.set(resource, buckets);
    }
    return buckets;
  }

  /**
   * Returns the next token with quota for the resource. When every token is
   * exhausted, returns the earliest reset time instead of throwing.
   */
  acquire(resource: RateLimitResource): AcquireResult {
    const now = this.#now();
    const nowMs = now.getTime();
    const buckets = this.#bucketsFor(resource);
    const count = this.#tokens.length;
    const start = this.#cursors.get(resource) ?? 0;

    for (let offset = 0; offset < count; offset += 1) {
      const index = (start + offset) % count;
      const bucket = buckets[index];
      if (bucket === undefined) {
        continue;
      }
      resetIfDue(bucket, nowMs);
      if (isExhausted(bucket, nowMs)) {
        continue;
      }
      this.#cursors.set(resource, (index + 1) % count);
      const token = this.#tokens[index];
      if (token === undefined) {
        continue;
      }
      return { ok: true, lease: { token, tokenIndex: index, resource } };
    }

    let earliest = Number.POSITIVE_INFINITY;
    for (const bucket of buckets) {
      resetIfDue(bucket, nowMs);
      if (bucket.resetAt !== null) {
        earliest = Math.min(earliest, bucket.resetAt.getTime());
      }
    }
    // All exhausted implies every bucket has a future resetAt.
    const resetAt = Number.isFinite(earliest) ? new Date(earliest) : new Date(nowMs);
    return { ok: false, resetAt, resource };
  }

  /** Applies x-ratelimit-* headers or GraphQL rateLimit fields to a token. */
  update(tokenIndex: number, resource: RateLimitResource, snapshot: RateLimitSnapshot): void {
    const bucket = this.#bucketsFor(resource)[tokenIndex];
    if (bucket === undefined) {
      return;
    }
    const nowMs = this.#now().getTime();
    bucket.limit = snapshot.limit;
    const resetAt = snapshot.resetAt;
    if (resetAt !== null && resetAt.getTime() <= nowMs) {
      // A response carrying an already-expired reset window means the quota has
      // rolled over; trust the reported remaining value instead of marking it stale.
      bucket.remaining = snapshot.remaining;
      bucket.resetAt = null;
    } else {
      bucket.remaining = snapshot.remaining;
      bucket.resetAt = resetAt;
    }
    bucket.fetchedAt = snapshot.fetchedAt;
    bucket.cost = snapshot.cost ?? null;
  }

  /** Marks a token exhausted until resetAt after a primary rate-limit response. */
  markRateLimited(tokenIndex: number, resource: RateLimitResource, resetAt: Date): void {
    const bucket = this.#bucketsFor(resource)[tokenIndex];
    if (bucket === undefined) {
      return;
    }
    bucket.remaining = 0;
    bucket.resetAt = resetAt;
    bucket.fetchedAt = this.#now();
  }

  /** Snapshot for diagnostics/tests. Does not expose the token value. */
  snapshot(tokenIndex: number, resource: RateLimitResource): RateLimitSnapshot | null {
    const bucket = this.#bucketsFor(resource)[tokenIndex];
    if (bucket === undefined) {
      return null;
    }
    resetIfDue(bucket, this.#now().getTime());
    return {
      limit: bucket.limit,
      remaining: bucket.remaining,
      resetAt: bucket.resetAt,
      fetchedAt: bucket.fetchedAt ?? this.#now(),
    };
  }

  /** Actual GraphQL query cost from the last response, for diagnostics only. */
  lastCost(tokenIndex: number, resource: RateLimitResource): number | null {
    return this.#bucketsFor(resource)[tokenIndex]?.cost ?? null;
  }

  tokenAt(index: number): string | undefined {
    return this.#tokens[index];
  }

  /** Replaces any known token values in a string before it reaches an error. */
  redact(text: string): string {
    let output = text;
    for (const token of this.#tokens) {
      if (token.length > 0 && output.includes(token)) {
        output = output.split(token).join("[REDACTED]");
      }
    }
    return output;
  }
}
