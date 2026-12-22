import { createHash } from "node:crypto";
import { consumeRateLimit, type Database, RATE_LIMITS, type RateLimitPolicy } from "@osquest/db";

/**
 * Postgres-backed fixed-window rate limits for every web write endpoint.
 *
 * The counters live in `rate_limit_buckets`, so limits are shared across all
 * serverless instances. Bucket keys hash the client IP or user UUID: the
 * database never stores raw IP addresses, and odd IPv6/bracket characters
 * cannot produce an invalid key.
 */

export interface RateLimitDecisionAllowed {
  readonly allowed: true;
}

export interface RateLimitDecisionDenied {
  readonly allowed: false;
  readonly retryAfterSeconds: number;
  readonly scope: string;
}

export type RateLimitDecision = RateLimitDecisionAllowed | RateLimitDecisionDenied;

export interface RateLimitCheck {
  readonly scope: string;
  readonly identifier: string;
  readonly policy: RateLimitPolicy;
}

/** Deterministic, bounded bucket key with the identifier hashed (no raw IPs). */
export function hashedBucketKey(scope: string, identifier: string): string {
  const digest = createHash("sha256").update(identifier, "utf8").digest("hex").slice(0, 32);
  return `${scope}:${digest}`;
}

/**
 * Checks each bucket in order, stopping at the first denied one. A denied hit
 * is still recorded, but the fixed window is never extended by denied hits (see
 * `consumeRateLimit`), so Retry-After is stable.
 */
export async function consumeWebRateLimits(
  db: Database,
  checks: readonly RateLimitCheck[],
  options: { readonly now?: Date } = {},
): Promise<RateLimitDecision> {
  for (const check of checks) {
    const result = await consumeRateLimit(db, {
      bucketKey: hashedBucketKey(check.scope, check.identifier),
      limit: check.policy.limit,
      windowSeconds: check.policy.windowSeconds,
      ...(options.now !== undefined ? { now: options.now } : {}),
    });
    if (!result.allowed) {
      return {
        allowed: false,
        retryAfterSeconds: result.retryAfterSeconds,
        scope: check.scope,
      };
    }
  }
  return { allowed: true };
}

/**
 * Best-effort client IP from trusted proxy headers (Vercel sets
 * `x-forwarded-for`). Falls back to a shared `"unknown"` bucket so missing
 * headers cannot bypass the IP cap entirely.
 */
export function clientIpFromHeaders(headers: { get(name: string): string | null }): string {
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
  readonly action: "start" | "abandon";
  /** Null when the caller is signed out: only the per-IP cap is checked. */
  readonly userId: string | null;
  readonly ip: string;
}

/** Per-IP then per-user limit for claim start/abandon (null user = IP only). */
export async function checkClaimRateLimit(
  db: Database,
  input: ClaimRateLimitInput,
  options: { readonly now?: Date } = {},
): Promise<RateLimitDecision> {
  const policies =
    input.action === "start"
      ? { ip: RATE_LIMITS.claimStartPerIp, user: RATE_LIMITS.claimStartPerUser }
      : { ip: RATE_LIMITS.claimAbandonPerIp, user: RATE_LIMITS.claimAbandonPerUser };
  const checks: RateLimitCheck[] = [
    { scope: `claim-${input.action}-ip`, identifier: input.ip, policy: policies.ip },
  ];
  if (input.userId !== null) {
    checks.push({
      scope: `claim-${input.action}-user`,
      identifier: input.userId,
      policy: policies.user,
    });
  }
  return consumeWebRateLimits(db, checks, options);
}

export interface SubmissionRateLimitInput {
  readonly userId: string;
  readonly ip: string;
}

export async function checkSubmissionRateLimit(
  db: Database,
  input: SubmissionRateLimitInput,
  options: { readonly now?: Date } = {},
): Promise<RateLimitDecision> {
  return consumeWebRateLimits(
    db,
    [
      { scope: "submission-ip", identifier: input.ip, policy: RATE_LIMITS.submissionPerIp },
      { scope: "submission-user", identifier: input.userId, policy: RATE_LIMITS.submissionPerUser },
    ],
    options,
  );
}

export interface NotificationRateLimitInput {
  readonly action: "read" | "write";
  readonly userId: string;
  /** Required for writes; read polling skips the per-IP bucket. */
  readonly ip?: string;
}

export async function checkNotificationRateLimit(
  db: Database,
  input: NotificationRateLimitInput,
  options: { readonly now?: Date } = {},
): Promise<RateLimitDecision> {
  if (input.action === "read") {
    return consumeWebRateLimits(
      db,
      [
        {
          scope: "notification-read-user",
          identifier: input.userId,
          policy: RATE_LIMITS.notificationReadPerUser,
        },
      ],
      options,
    );
  }
  const checks: RateLimitCheck[] = [
    {
      scope: "notification-write-ip",
      identifier: input.ip ?? "unknown",
      policy: RATE_LIMITS.notificationWritePerIp,
    },
    {
      scope: "notification-write-user",
      identifier: input.userId,
      policy: RATE_LIMITS.notificationWritePerUser,
    },
  ];
  return consumeWebRateLimits(db, checks, options);
}

export interface AdminMutationRateLimitInput {
  readonly userId: string;
  readonly ip: string;
}

export async function checkAdminMutationRateLimit(
  db: Database,
  input: AdminMutationRateLimitInput,
  options: { readonly now?: Date } = {},
): Promise<RateLimitDecision> {
  return consumeWebRateLimits(
    db,
    [
      { scope: "admin-mutation-ip", identifier: input.ip, policy: RATE_LIMITS.adminMutationPerIp },
      {
        scope: "admin-mutation-user",
        identifier: input.userId,
        policy: RATE_LIMITS.adminMutationPerUser,
      },
    ],
    options,
  );
}

export interface AccountRateLimitInput {
  readonly action: "export" | "delete";
  readonly userId: string;
  readonly ip: string;
}

export async function checkAccountRateLimit(
  db: Database,
  input: AccountRateLimitInput,
  options: { readonly now?: Date } = {},
): Promise<RateLimitDecision> {
  const policies =
    input.action === "export"
      ? { ip: RATE_LIMITS.accountExportPerIp, user: RATE_LIMITS.accountExportPerUser }
      : { ip: RATE_LIMITS.accountDeletePerIp, user: RATE_LIMITS.accountDeletePerUser };
  return consumeWebRateLimits(
    db,
    [
      { scope: `account-${input.action}-ip`, identifier: input.ip, policy: policies.ip },
      { scope: `account-${input.action}-user`, identifier: input.userId, policy: policies.user },
    ],
    options,
  );
}

export async function checkRevalidateRateLimit(
  db: Database,
  input: { readonly ip: string },
  options: { readonly now?: Date } = {},
): Promise<RateLimitDecision> {
  return consumeWebRateLimits(
    db,
    [{ scope: "revalidate-ip", identifier: input.ip, policy: RATE_LIMITS.revalidatePerIp }],
    options,
  );
}

export async function checkAnalyticsCollectRateLimit(
  db: Database,
  input: { readonly ip: string },
  options: { readonly now?: Date } = {},
): Promise<RateLimitDecision> {
  return consumeWebRateLimits(
    db,
    [
      {
        scope: "analytics-collect-ip",
        identifier: input.ip,
        policy: RATE_LIMITS.analyticsCollectPerIp,
      },
    ],
    options,
  );
}

export async function checkAnalyticsReadRateLimit(
  db: Database,
  input: { readonly userId: string; readonly ip: string },
  options: { readonly now?: Date } = {},
): Promise<RateLimitDecision> {
  return consumeWebRateLimits(
    db,
    [
      { scope: "analytics-read-ip", identifier: input.ip, policy: RATE_LIMITS.analyticsReadPerIp },
      {
        scope: "analytics-read-user",
        identifier: input.userId,
        policy: RATE_LIMITS.analyticsReadPerUser,
      },
    ],
    options,
  );
}
