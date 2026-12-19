/**
 * Fixed-window in-memory rate limiter for claim endpoints.
 *
 * No new dependency: a single-process Map keyed by `bucket:identifier`.
 * Multi-instance limits are approximate per instance (documented in
 * docs/DECISIONS.md); Postgres constraints and the active-claim cap remain the
 * authoritative guard. Memory is bounded by sweeping expired windows and then
 * evicting the oldest key when `maxKeys` is reached.
 */

export interface RateLimitRule {
  readonly limit: number;
  readonly windowMs: number;
}

export interface RateLimitResult {
  readonly allowed: boolean;
  readonly limit: number;
  readonly remaining: number;
  readonly retryAfterSeconds: number;
}

interface WindowEntry {
  readonly count: number;
  readonly resetAt: number;
}

export interface FixedWindowRateLimiterOptions {
  readonly now?: () => number;
  readonly maxKeys?: number;
}

const DEFAULT_MAX_KEYS = 10_000;

export class FixedWindowRateLimiter {
  readonly #now: () => number;
  readonly #maxKeys: number;
  readonly #entries = new Map<string, WindowEntry>();

  constructor(options: FixedWindowRateLimiterOptions = {}) {
    this.#now = options.now ?? Date.now;
    this.#maxKeys = options.maxKeys ?? DEFAULT_MAX_KEYS;
  }

  /** Records a hit for `key` if under the rule; never mutates when denied. */
  check(key: string, rule: RateLimitRule): RateLimitResult {
    const now = this.#now();
    const existing = this.#entries.get(key);
    if (existing !== undefined && existing.resetAt <= now) {
      this.#entries.delete(key);
    }
    const current = this.#entries.get(key);
    if (current === undefined) {
      if (this.#entries.size >= this.#maxKeys) this.#evictOne(now);
      this.#entries.set(key, { count: 1, resetAt: now + rule.windowMs });
      return {
        allowed: true,
        limit: rule.limit,
        remaining: Math.max(0, rule.limit - 1),
        retryAfterSeconds: 0,
      };
    }
    if (current.count >= rule.limit) {
      return {
        allowed: false,
        limit: rule.limit,
        remaining: 0,
        retryAfterSeconds: Math.max(1, Math.ceil((current.resetAt - now) / 1000)),
      };
    }
    const next: WindowEntry = { count: current.count + 1, resetAt: current.resetAt };
    this.#entries.set(key, next);
    return {
      allowed: true,
      limit: rule.limit,
      remaining: Math.max(0, rule.limit - next.count),
      retryAfterSeconds: 0,
    };
  }

  /** Test helper: clears all windows. */
  reset(): void {
    this.#entries.clear();
  }

  get size(): number {
    return this.#entries.size;
  }

  #evictOne(now: number): void {
    for (const [key, entry] of this.#entries) {
      if (entry.resetAt <= now) {
        this.#entries.delete(key);
        return;
      }
    }
    const oldest = this.#entries.keys().next();
    if (oldest.done !== true) this.#entries.delete(oldest.value);
  }
}

/** Claim rate-limit rules (per rolling fixed window). */
export const CLAIM_RATE_LIMITS = {
  startPerUser: { limit: 10, windowMs: 60_000 },
  startPerIp: { limit: 30, windowMs: 60_000 },
  abandonPerUser: { limit: 20, windowMs: 60_000 },
  abandonPerIp: { limit: 60, windowMs: 60_000 },
} as const satisfies Record<string, RateLimitRule>;

declare global {
  var __osquestClaimRateLimiter: FixedWindowRateLimiter | undefined;
}

/** Process-wide limiter (kept on globalThis so dev HMR does not reset it). */
export function getClaimRateLimiter(): FixedWindowRateLimiter {
  if (globalThis.__osquestClaimRateLimiter === undefined) {
    globalThis.__osquestClaimRateLimiter = new FixedWindowRateLimiter();
  }
  return globalThis.__osquestClaimRateLimiter;
}

/**
 * Best-effort client IP from trusted proxy headers (Vercel sets
 * `x-forwarded-for`). Falls back to a shared "unknown" bucket so missing
 * headers cannot bypass the IP cap entirely.
 */
export function clientIpFromHeaders(headers: Headers): string {
  const forwarded = headers.get("x-forwarded-for");
  if (forwarded !== null) {
    const first = forwarded.split(",")[0]?.trim();
    if (first !== undefined && first.length > 0 && first.length <= 64) return first;
  }
  const realIp = headers.get("x-real-ip")?.trim();
  if (realIp !== undefined && realIp.length > 0 && realIp.length <= 64) return realIp;
  return "unknown";
}

export interface ClaimRateLimitInput {
  readonly limiter: FixedWindowRateLimiter;
  readonly action: "start" | "abandon";
  readonly userId: string;
  readonly ip: string;
}

export type ClaimRateLimitDecision =
  | { readonly allowed: true }
  | { readonly allowed: false; readonly retryAfterSeconds: number; readonly scope: "user" | "ip" };

/** Checks the per-IP cap first, then the per-user cap. */
export function checkClaimRateLimit(input: ClaimRateLimitInput): ClaimRateLimitDecision {
  const rules =
    input.action === "start"
      ? { user: CLAIM_RATE_LIMITS.startPerUser, ip: CLAIM_RATE_LIMITS.startPerIp }
      : { user: CLAIM_RATE_LIMITS.abandonPerUser, ip: CLAIM_RATE_LIMITS.abandonPerIp };

  const ipResult = input.limiter.check(`ip:${input.action}:${input.ip}`, rules.ip);
  if (!ipResult.allowed) {
    return { allowed: false, retryAfterSeconds: ipResult.retryAfterSeconds, scope: "ip" };
  }
  const userResult = input.limiter.check(`user:${input.action}:${input.userId}`, rules.user);
  if (!userResult.allowed) {
    return { allowed: false, retryAfterSeconds: userResult.retryAfterSeconds, scope: "user" };
  }
  return { allowed: true };
}
