import type { AbandonClaimResult, ClaimStatus, StartClaimResult } from "@osquest/db";
import { z } from "zod";

/**
 * Claim HTTP boundary helpers (pure): zod validation of issue ids/bodies,
 * GitHub redirect target validation, mapping of typed `@osquest/db` results to
 * HTTP responses, and user-facing claim error notices.
 */

export const CLAIM_BODY_MAX_BYTES = 4096;

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const uuidSchema = z.string().regex(UUID_PATTERN, "must be a UUID");
const issueBodySchema = z.object({ issueId: uuidSchema }).strict();

export type ParseClaimBodyResult =
  | { readonly ok: true; readonly issueId: string }
  | { readonly ok: false; readonly fields: readonly string[] };

/** Strict `{ issueId: uuid }` JSON body shared by claim start and abandon. */
export function parseClaimIssueBody(input: unknown): ParseClaimBodyResult {
  const parsed = issueBodySchema.safeParse(input);
  if (!parsed.success) {
    const fields = [
      ...new Set(parsed.error.issues.map((issue) => issue.path.join(".") || "(root)")),
    ];
    return { ok: false, fields };
  }
  return { ok: true, issueId: parsed.data.issueId };
}

/** Validates the `?issue=` query parameter (UUID) of the start route. */
export function parseIssueIdParam(value: unknown): string | null {
  const parsed = uuidSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/**
 * Defense in depth before redirecting a browser: only canonical GitHub issue
 * URLs are ever allowed as the post-claim destination.
 */
export function isAllowedGitHubIssueUrl(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol !== "https:") return false;
  if (url.hostname !== "github.com" || url.port !== "") return false;
  if (url.username !== "" || url.password !== "") return false;
  return /^\/[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9._-]+\/issues\/[1-9][0-9]*$/.test(
    url.pathname,
  );
}

/** Same defense in depth for stored resolved PR links rendered on /dashboard. */
export function isAllowedGitHubPullRequestUrl(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol !== "https:") return false;
  if (url.hostname !== "github.com" || url.port !== "") return false;
  if (url.username !== "" || url.password !== "") return false;
  return /^\/[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9._-]+\/pull\/[1-9][0-9]*$/.test(
    url.pathname,
  );
}

export const CLAIM_ERROR_CODES = [
  "unauthenticated",
  "banned",
  "issue_not_found",
  "issue_closed",
  "repo_unlisted",
  "rating_in_progress",
  "manual_review",
  "limit_reached",
  "duplicate_claim",
  "rate_limited",
  "invalid_request",
  "claim_not_found",
  "claim_conflict",
] as const;
export type ClaimErrorCode = (typeof CLAIM_ERROR_CODES)[number];

const CLAIM_ERROR_MESSAGES: Readonly<Record<ClaimErrorCode, string>> = {
  unauthenticated: "Sign in with GitHub to claim an issue.",
  banned: "This account cannot claim issues.",
  issue_not_found: "That issue could not be found.",
  issue_closed: "That issue is closed and can no longer be claimed.",
  repo_unlisted: "That repository is not open for claims.",
  rating_in_progress: "This issue is still being rated. Try again shortly.",
  manual_review: "This issue is waiting for manual rating review.",
  limit_reached: "You already hold the maximum of 5 active claims.",
  duplicate_claim: "You already have a finished claim on this issue.",
  rate_limited: "Too many claim requests. Wait a moment and try again.",
  invalid_request: "That claim request was not valid.",
  claim_not_found: "No claim was found for that issue.",
  claim_conflict: "Only active claims can be abandoned.",
};

export function claimErrorMessage(code: ClaimErrorCode): string {
  return CLAIM_ERROR_MESSAGES[code];
}

/** Maps an untrusted `claim_error` query value to a known code or null. */
export function parseClaimErrorCode(value: unknown): ClaimErrorCode | null {
  if (typeof value !== "string") return null;
  return (CLAIM_ERROR_CODES as readonly string[]).includes(value)
    ? (value as ClaimErrorCode)
    : null;
}

export function loginRedirectForIssue(issueId: string): string {
  const callbackUrl = `/api/claims/start?issue=${encodeURIComponent(issueId)}`;
  return `/login?callbackUrl=${encodeURIComponent(callbackUrl)}`;
}

export function claimErrorRedirect(code: ClaimErrorCode): string {
  return `/dashboard?claim_error=${encodeURIComponent(code)}`;
}

export interface ClaimSuccessBody {
  readonly ok: true;
  readonly kind: "created" | "existing" | "reactivated";
  readonly issueUrl: string;
  readonly claimId: string;
  readonly status: ClaimStatus;
  readonly ratingAtClaim: number;
  readonly pointsAtClaim: number;
}

export interface ClaimErrorBody {
  readonly ok: false;
  readonly error: ClaimErrorCode;
  readonly message: string;
  readonly fields?: readonly string[];
  readonly limit?: number;
  readonly status?: ClaimStatus;
  readonly reasons?: readonly string[];
}

export interface ClaimErrorOutcome {
  readonly status: number;
  readonly body: ClaimErrorBody;
}

export interface ClaimOutcome {
  readonly status: number;
  readonly body: ClaimSuccessBody | ClaimErrorBody;
}

function errorOutcome(
  status: number,
  error: ClaimErrorCode,
  extra: {
    readonly fields?: readonly string[];
    readonly limit?: number;
    readonly status?: ClaimStatus;
    readonly reasons?: readonly string[];
  } = {},
): ClaimErrorOutcome {
  return {
    status,
    body: {
      ok: false,
      error,
      message: claimErrorMessage(error),
      ...(extra.fields !== undefined ? { fields: extra.fields } : {}),
      ...(extra.limit !== undefined ? { limit: extra.limit } : {}),
      ...(extra.status !== undefined ? { status: extra.status } : {}),
      ...(extra.reasons !== undefined ? { reasons: extra.reasons } : {}),
    },
  };
}

/** Maps `startClaim` results to API statuses/bodies (idempotent kinds succeed). */
export function mapStartClaimResult(result: StartClaimResult): ClaimOutcome {
  switch (result.kind) {
    case "created":
    case "existing":
    case "reactivated":
      return {
        status: result.kind === "created" ? 201 : 200,
        body: {
          ok: true,
          kind: result.kind,
          issueUrl: result.url,
          claimId: result.claim.id,
          status: result.claim.status,
          ratingAtClaim: result.claim.ratingAtClaim,
          pointsAtClaim: result.claim.pointsAtClaim,
        },
      };
    case "user_not_found":
      return errorOutcome(401, "unauthenticated");
    case "banned":
      return errorOutcome(403, "banned");
    case "issue_not_found":
      return errorOutcome(404, "issue_not_found");
    case "closed":
      return errorOutcome(409, "issue_closed");
    case "repo_unlisted":
      return errorOutcome(409, "repo_unlisted");
    case "rating_in_progress":
      return errorOutcome(409, "rating_in_progress", { reasons: result.reasons });
    case "manual_review":
      return errorOutcome(409, "manual_review", { reasons: result.reasons });
    case "limit_reached":
      return errorOutcome(409, "limit_reached", { limit: result.limit });
    case "duplicate_inactive":
      return errorOutcome(409, "duplicate_claim", { status: result.status });
  }
}

export interface AbandonSuccessBody {
  readonly ok: true;
  readonly kind: "abandoned" | "already_abandoned";
  readonly claimId: string;
  readonly status: ClaimStatus;
}

export type AbandonHttpOutcome = {
  readonly status: number;
  readonly body: AbandonSuccessBody | ClaimErrorBody;
};

export function mapAbandonClaimResult(result: AbandonClaimResult): AbandonHttpOutcome {
  switch (result.kind) {
    case "abandoned":
    case "already_abandoned":
      return {
        status: 200,
        body: {
          ok: true,
          kind: result.kind,
          claimId: result.claim.id,
          status: result.claim.status,
        },
      };
    case "user_not_found":
      return errorOutcome(401, "unauthenticated");
    case "banned":
      return errorOutcome(403, "banned");
    case "not_found":
      return errorOutcome(404, "claim_not_found");
    case "conflict":
      return errorOutcome(409, "claim_conflict", { status: result.status });
  }
}

export const CLAIM_NO_STORE_HEADERS = { "cache-control": "no-store" } as const;

export function claimJsonResponse(
  body: unknown,
  status: number,
  extraHeaders?: HeadersInit,
): Response {
  const headers = new Headers(extraHeaders);
  headers.set("cache-control", "no-store");
  return Response.json(body, { status, headers });
}

/** Small no-store redirect response (303 by default) with a relative Location. */
export function noStoreRedirect(location: string, status: 302 | 303 = 303): Response {
  return new Response(null, {
    status,
    headers: { location, "cache-control": "no-store" },
  });
}

export function rateLimitedJsonResponse(retryAfterSeconds: number): Response {
  const seconds = Math.max(1, Math.ceil(retryAfterSeconds));
  return claimJsonResponse(
    { ok: false, error: "rate_limited", message: claimErrorMessage("rate_limited") },
    429,
    { "retry-after": String(seconds) },
  );
}

/** Minimal rate-limit page for browser navigations (GET /api/claims/start). */
export function rateLimitedPageResponse(retryAfterSeconds: number): Response {
  const seconds = Math.max(1, Math.ceil(retryAfterSeconds));
  const html = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="robots" content="noindex"><title>Too many requests · MUGEN</title></head>
<body>
<main>
<h1>Too many claim requests</h1>
<p>Please wait ${seconds} second${seconds === 1 ? "" : "s"} and try again.</p>
<p><a href="/">Back to MUGEN</a></p>
</main>
</body>
</html>`;
  return new Response(html, {
    status: 429,
    headers: {
      "cache-control": "no-store",
      "retry-after": String(seconds),
      "content-type": "text/html; charset=utf-8",
    },
  });
}
