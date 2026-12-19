import { truncateAiResponseBody } from "../ai/client";

export interface RateAiSummaryStats {
  readonly itemsProcessed?: unknown;
  readonly rated?: unknown;
  readonly updated?: unknown;
  readonly fallbacks?: unknown;
  readonly skippedCurrent?: unknown;
  readonly affectedRepos?: unknown;
  readonly budgetExhausted?: unknown;
  readonly circuitBreakerCategory?: unknown;
  readonly errors?: unknown;
}

function count(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

function errorCategories(errors: readonly unknown[]): string {
  if (errors.length === 0) return "none";
  const counts = new Map<string, number>();
  for (const error of errors) {
    const kind =
      error !== null &&
      typeof error === "object" &&
      typeof (error as { kind?: unknown }).kind === "string"
        ? (error as { kind: string }).kind
        : "unknown";
    counts.set(kind, (counts.get(kind) ?? 0) + 1);
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([kind, n]) => `${kind}:${n}`)
    .join(",");
}

export interface RateAiDryRunFailure {
  readonly kind?: unknown;
  readonly responseBody?: unknown;
}

/**
 * Formats one dry-run failed-call diagnostic line. Only the provider response
 * body is printed (truncated to 300 characters), never request headers or keys.
 */
export function formatRateAiDryRunFailure(failure: RateAiDryRunFailure): string | null {
  if (typeof failure.responseBody !== "string" || failure.responseBody.length === 0) {
    return null;
  }
  const kind = typeof failure.kind === "string" ? failure.kind : "unknown";
  return `dry-run ${kind}: providerResponse=${truncateAiResponseBody(failure.responseBody)}`;
}

/**
 * Formats the one-line `worker:rate-ai` summary, including stored error
 * categories and the next UTC budget-day reset in UTC and machine local time.
 */
export function formatRateAiSummary(stats: RateAiSummaryStats, now: Date = new Date()): string {
  const errors = Array.isArray(stats.errors) ? stats.errors : [];
  const year = now.getUTCFullYear();
  const month = now.getUTCMonth();
  const date = now.getUTCDate();
  const day = `${String(year).padStart(4, "0")}-${pad2(month + 1)}-${pad2(date)}`;
  const nextReset = new Date(Date.UTC(year, month, date + 1, 0, 0, 0));
  const resetDay = `${String(nextReset.getUTCFullYear()).padStart(4, "0")}-${pad2(nextReset.getUTCMonth() + 1)}-${pad2(nextReset.getUTCDate())}`;
  const localReset = `${pad2(nextReset.getHours())}:${pad2(nextReset.getMinutes())} local`;
  const circuitBreaker =
    typeof stats.circuitBreakerCategory === "string"
      ? ` circuitBreaker=${stats.circuitBreakerCategory}`
      : "";
  return `rate-ai: scanned=${count(stats.itemsProcessed)} rated=${count(stats.rated)} updated=${count(stats.updated)} fallbacks=${count(stats.fallbacks)} skipped=${count(stats.skippedCurrent)} affectedRepos=${count(stats.affectedRepos)} budgetExhausted=${String(stats.budgetExhausted === true)} errors=${errors.length} errorCategories=${errorCategories(errors)}${circuitBreaker} budget day ${day} resets ${resetDay} 00:00 UTC / ${localReset}`;
}
