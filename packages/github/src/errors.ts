export type GitHubErrorKind =
  | "not_found"
  | "forbidden"
  | "rate_limited"
  | "secondary_rate_limited"
  | "transient"
  | "schema_mismatch";

interface BaseGitHubError {
  /** Human-readable summary. Never contains tokens, headers or response bodies. */
  readonly message: string;
  readonly method: string;
  readonly url: string;
  readonly requestId: string | null;
}

export interface NotFoundError extends BaseGitHubError {
  readonly kind: "not_found";
  readonly retryable: false;
  readonly status: number;
}

export interface ForbiddenError extends BaseGitHubError {
  readonly kind: "forbidden";
  readonly retryable: false;
  readonly status: number;
}

export interface RateLimitedError extends BaseGitHubError {
  readonly kind: "rate_limited";
  readonly retryable: true;
  readonly status: number;
  /** Time when the earliest exhausted token quota resets. */
  readonly resetAt: Date;
  readonly resource: string;
}

export interface SecondaryRateLimitedError extends BaseGitHubError {
  readonly kind: "secondary_rate_limited";
  readonly retryable: true;
  readonly status: number;
  /** Time after which a retry is allowed. */
  readonly retryAt: Date;
  readonly retryAfterSeconds: number | null;
}

export interface TransientError extends BaseGitHubError {
  readonly kind: "transient";
  readonly retryable: true;
  readonly status: number | null;
  readonly causeCode: string | null;
}

export interface SchemaMismatchError extends BaseGitHubError {
  readonly kind: "schema_mismatch";
  readonly retryable: false;
  readonly status: number | null;
  readonly issues: readonly string[];
}

export type GitHubError =
  | NotFoundError
  | ForbiddenError
  | RateLimitedError
  | SecondaryRateLimitedError
  | TransientError
  | SchemaMismatchError;

export function isRetryable(error: GitHubError): boolean {
  return error.retryable;
}

export function isSchemaMismatch(error: GitHubError): error is SchemaMismatchError {
  return error.kind === "schema_mismatch";
}

export function isNotFound(error: GitHubError): error is NotFoundError {
  return error.kind === "not_found";
}
