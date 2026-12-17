export const DEFAULT_SEARCH_REQUESTS_PER_MINUTE = 30;
export const SEARCH_WINDOW_MS = 60_000;

export interface SearchLimiterOptions {
  /** Sliding window length. Defaults to 60 seconds. */
  readonly windowMs?: number;
  /** Requests allowed per window per token. Defaults to GitHub's 30/min. */
  readonly limitPerWindow?: number;
  readonly now: () => Date;
}

export type SearchSlot =
  { readonly allowed: true } | { readonly allowed: false; readonly waitUntil: Date };

/**
 * Dedicated per-token sliding-window limiter for /search/* endpoints, which
 * have a stricter limit (30 requests/minute authenticated) than the core API.
 */
export class SearchLimiter {
  readonly #limit: number;
  readonly #windowMs: number;
  readonly #now: () => Date;
  readonly #requests = new Map<number, number[]>();

  constructor(options: SearchLimiterOptions) {
    this.#limit = options.limitPerWindow ?? DEFAULT_SEARCH_REQUESTS_PER_MINUTE;
    this.#windowMs = options.windowMs ?? SEARCH_WINDOW_MS;
    this.#now = options.now;
    if (this.#limit < 1) {
      throw new Error("SearchLimiter limitPerWindow must be at least 1");
    }
    if (this.#windowMs < 1) {
      throw new Error("SearchLimiter windowMs must be at least 1");
    }
  }

  /** Attempts to reserve a slot for the token. Does not sleep. */
  tryAcquire(tokenIndex: number): SearchSlot {
    const nowMs = this.#now().getTime();
    const cutoff = nowMs - this.#windowMs;
    const existing = this.#requests.get(tokenIndex) ?? [];
    const recent = existing.filter((timestamp) => timestamp > cutoff);
    if (recent.length >= this.#limit) {
      this.#requests.set(tokenIndex, recent);
      const oldest = recent[0];
      const waitUntil = new Date((oldest ?? nowMs) + this.#windowMs);
      return { allowed: false, waitUntil };
    }
    recent.push(nowMs);
    this.#requests.set(tokenIndex, recent);
    return { allowed: true };
  }

  /** Number of requests recorded in the current window (diagnostics/tests). */
  usage(tokenIndex: number): number {
    const nowMs = this.#now().getTime();
    const cutoff = nowMs - this.#windowMs;
    return (this.#requests.get(tokenIndex) ?? []).filter((timestamp) => timestamp > cutoff).length;
  }
}
