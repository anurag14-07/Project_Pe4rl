"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import type { AdminDiscoveryRequestSummary } from "@/lib/admin-discovery";

const POLL_INTERVAL_MS = 2500;

interface Feedback {
  readonly kind: "error" | "info";
  readonly message: string;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === "string";
}

function numberStat(stats: Record<string, unknown>, key: string): number | null {
  const value = stats[key];
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function isAdminDiscoveryActive(
  request: Pick<AdminDiscoveryRequestSummary, "status"> | null,
): boolean {
  return request !== null && (request.status === "queued" || request.status === "running");
}

/** Safely narrows a request summary from the discovery API JSON. */
export function parseAdminDiscoveryRequestSummary(
  value: unknown,
): AdminDiscoveryRequestSummary | null {
  const record = asRecord(value);
  if (record === null) return null;
  if (record.status !== "queued" && record.status !== "running") {
    if (record.status !== "completed" && record.status !== "failed") return null;
  }
  if (typeof record.id !== "string" || record.id.length === 0) return null;
  if (typeof record.requestedAt !== "string" || record.requestedAt.length === 0) return null;
  if (!isNullableString(record.startedAt)) return null;
  if (!isNullableString(record.finishedAt)) return null;
  if (!isNullableString(record.errorMessage)) return null;
  if (
    typeof record.resultLimit !== "number" ||
    !Number.isInteger(record.resultLimit) ||
    record.resultLimit < 1 ||
    record.resultLimit > 50
  ) {
    return null;
  }
  const stats = asRecord(record.stats);
  if (stats === null) return null;
  return {
    id: record.id,
    status: record.status,
    requestedAt: record.requestedAt,
    startedAt: record.startedAt,
    finishedAt: record.finishedAt,
    resultLimit: record.resultLimit,
    stats,
    errorMessage: record.errorMessage,
  };
}

/**
 * Parses `GET /api/admin/discovery`: a summary, `null` when no request exists,
 * or `"invalid"` for a malformed payload.
 */
export function parseAdminDiscoveryStatusPayload(
  value: unknown,
): AdminDiscoveryRequestSummary | null | "invalid" {
  const record = asRecord(value);
  if (record === null || record.ok !== true || !("latest" in record)) return "invalid";
  if (record.latest === null) return null;
  const latest = asRecord(record.latest);
  if (latest === null) return "invalid";
  return parseAdminDiscoveryRequestSummary(latest.request) ?? "invalid";
}

export function adminDiscoveryErrorMessage(
  code: string,
  httpStatus: number,
  fields: readonly string[] = [],
  retryAfterSeconds: number | null = null,
): string {
  switch (code) {
    case "unauthenticated":
      return "Your session has expired. Sign in again.";
    case "forbidden":
      return "Only administrators can find repositories.";
    case "rate_limited":
      return retryAfterSeconds !== null &&
        Number.isFinite(retryAfterSeconds) &&
        retryAfterSeconds > 0
        ? `Too many requests. Try again in ${Math.ceil(retryAfterSeconds)} seconds.`
        : "Too many requests. Try again in a minute.";
    case "invalid_body":
      return fields.length > 0
        ? `The request was not accepted (${fields.join(", ")}). Reload the page and try again.`
        : "The request was not accepted. Reload the page and try again.";
    case "invalid_json":
    case "payload_too_large":
      return "The request could not be read. Reload the page and try again.";
    case "invalid_origin":
    case "cross_site_request":
    case "invalid_content_type":
    case "method_not_allowed":
      return "The request was blocked for security reasons. Reload the page and try again.";
    case "internal_error":
    case "invalid_request":
      return "Something went wrong on the server. Try again.";
    default:
      return `The request failed (HTTP ${httpStatus}).`;
  }
}

export function adminDiscoveryStatusMessage(request: AdminDiscoveryRequestSummary | null): string {
  if (request === null) return "No repository search has run yet.";
  switch (request.status) {
    case "queued":
      return "Search queued. The worker will pick it up on its next run, usually within a minute.";
    case "running":
      return "Searching GitHub with the standard good-first-issue queries and quality gates…";
    case "completed": {
      const stored = numberStat(request.stats, "stored");
      if (stored === null) {
        return `Search complete — up to ${request.resultLimit} repositories were saved for review.`;
      }
      return `Search complete — ${stored} ${stored === 1 ? "repository" : "repositories"} saved for review (limit ${request.resultLimit}).`;
    }
    case "failed": {
      const reason = request.errorMessage?.trim();
      return reason !== undefined && reason.length > 0
        ? `Search failed: ${reason}`
        : "Search failed. Try again.";
    }
  }
}

export function adminDiscoveryStatsMessage(
  request: AdminDiscoveryRequestSummary | null,
): string | null {
  if (request?.status !== "completed") return null;
  const found = numberStat(request.stats, "candidatesFound");
  const rejected = numberStat(request.stats, "rejected");
  const skippedExisting = numberStat(request.stats, "skippedExisting");
  const parts: string[] = [];
  if (found !== null) parts.push(`${found} candidates checked`);
  if (rejected !== null) parts.push(`${rejected} failed quality gates`);
  if (skippedExisting !== null) parts.push(`${skippedExisting} already known`);
  return parts.length > 0 ? parts.join(" · ") : null;
}

function retryAfterSeconds(response: Response): number | null {
  const header = response.headers.get("retry-after");
  if (header === null || !/^[0-9]+$/.test(header.trim())) return null;
  const seconds = Number(header.trim());
  return Number.isFinite(seconds) && seconds > 0 ? seconds : null;
}

/**
 * Admin "Find repos" controls. POST queues (or reuses) a durable worker
 * discovery request; while it is queued/running the component polls GET and
 * refreshes the server-rendered candidate list once the worker finishes.
 */
export function AdminFindRepos({
  initialRequest,
}: Readonly<{ initialRequest: AdminDiscoveryRequestSummary | null }>) {
  const router = useRouter();
  const [request, setRequest] = useState<AdminDiscoveryRequestSummary | null>(initialRequest);
  const [pending, setPending] = useState(false);
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const active = isAdminDiscoveryActive(request);

  useEffect(() => {
    setRequest(initialRequest);
    setFeedback(null);
  }, [initialRequest]);

  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    async function poll(): Promise<void> {
      if (cancelled) return;
      try {
        const response = await fetch("/api/admin/discovery", {
          method: "GET",
          headers: { accept: "application/json" },
          credentials: "same-origin",
          cache: "no-store",
        });
        if (cancelled) return;
        if (response.status === 401 || response.status === 403) {
          setFeedback({
            kind: "error",
            message:
              response.status === 401
                ? "Your session has expired. Sign in again to check search status."
                : "Only administrators can view repository searches.",
          });
          return;
        }
        let raw: unknown = null;
        try {
          raw = (await response.json()) as unknown;
        } catch {
          raw = null;
        }
        if (cancelled) return;
        const parsed = parseAdminDiscoveryStatusPayload(raw);
        if (response.ok && parsed !== "invalid") {
          if (parsed === null) {
            setRequest(null);
            setFeedback(null);
            router.refresh();
            return;
          }
          setRequest(parsed);
          if (!isAdminDiscoveryActive(parsed)) {
            setFeedback(null);
            router.refresh();
            return;
          }
        } else {
          setFeedback({ kind: "info", message: "Could not refresh search status. Retrying…" });
        }
      } catch {
        if (!cancelled) {
          setFeedback({
            kind: "info",
            message: "Connection problem while checking search status. Retrying…",
          });
        }
      }
      if (!cancelled) {
        timer = setTimeout(() => {
          void poll();
        }, POLL_INTERVAL_MS);
      }
    }

    void poll();
    return () => {
      cancelled = true;
      if (timer !== null) clearTimeout(timer);
    };
  }, [active, router]);

  async function handleFindRepos(): Promise<void> {
    if (pending || active) return;
    setPending(true);
    setFeedback(null);
    try {
      const response = await fetch("/api/admin/discovery", {
        method: "POST",
        credentials: "same-origin",
        headers: { accept: "application/json", "content-type": "application/json" },
        body: "{}",
      });
      let raw: unknown = null;
      try {
        raw = (await response.json()) as unknown;
      } catch {
        raw = null;
      }
      const record = asRecord(raw);
      if (!response.ok || record === null || record.ok !== true) {
        const code = typeof record?.error === "string" ? record.error : "unknown";
        const fields = Array.isArray(record?.fields)
          ? record.fields.filter((field): field is string => typeof field === "string")
          : [];
        setFeedback({
          kind: "error",
          message: adminDiscoveryErrorMessage(
            code,
            response.status,
            fields,
            retryAfterSeconds(response),
          ),
        });
        return;
      }
      const summary = parseAdminDiscoveryRequestSummary(record.request);
      if (summary === null) {
        setFeedback({
          kind: "error",
          message: "The server returned an unexpected response. Reload the page and try again.",
        });
        return;
      }
      setRequest(summary);
      router.refresh();
    } catch {
      setFeedback({
        kind: "error",
        message: "Network error — check your connection and try again.",
      });
    } finally {
      setPending(false);
    }
  }

  const statusMessage = adminDiscoveryStatusMessage(request);
  const statsMessage = adminDiscoveryStatsMessage(request);
  const buttonLabel = pending ? "Starting search…" : active ? "Finding repos…" : "Find repos";

  return (
    <div className="admin-discovery-controls">
      <button
        type="button"
        className="btn btn-primary"
        disabled={pending || active}
        aria-busy={pending || active}
        onClick={() => {
          void handleFindRepos();
        }}
      >
        {buttonLabel}
      </button>
      <p className="admin-hint" role="status" aria-live="polite">
        {statusMessage}
      </p>
      {statsMessage !== null ? <p className="admin-hint">{statsMessage}</p> : null}
      {feedback !== null ? (
        <p
          className={feedback.kind === "error" ? "notice admin-discovery-feedback" : "admin-hint"}
          role={feedback.kind === "error" ? "alert" : "status"}
        >
          {feedback.message}
        </p>
      ) : null}
    </div>
  );
}
