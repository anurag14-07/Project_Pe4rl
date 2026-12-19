"use client";

import { useRouter } from "next/navigation";
import { type FormEvent, useState } from "react";

type ReviewState = "pending" | "approved" | "dismissed";
type PublicationStatus = "listed" | "hidden" | "removed";
type PendingAction = "approve" | "dismiss" | "defer" | "override" | null;

interface Feedback {
  readonly kind: "success" | "error";
  readonly message: string;
}

interface AdminReviewActionsProps {
  readonly repoId: string;
  readonly repoName: string;
  readonly reviewState: ReviewState;
  readonly status: PublicationStatus;
}

const MAX_REASON_LENGTH = 1000;

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function errorMessage(
  code: string,
  serverMessage: string | undefined,
  fields: readonly string[],
  httpStatus: number,
): string {
  switch (code) {
    case "unauthenticated":
      return "Your session has expired. Sign in again.";
    case "forbidden":
      return "Your account does not have admin review access.";
    case "not_found":
      return "Repository not found. It may have been removed.";
    case "dismissed_requires_override":
      return "Dismissed repositories can only be changed with an override and a reason.";
    case "removed":
      return "Removed repositories cannot be approved.";
    case "conflict":
      return serverMessage !== undefined && serverMessage.length > 0
        ? serverMessage
        : "This action conflicts with the repository's current state.";
    case "invalid_body":
      return fields.length > 0
        ? `Check the form fields: ${fields.join(", ")}.`
        : "Check the form and try again.";
    case "invalid_json":
      return "The request could not be read. Reload the page and try again.";
    case "payload_too_large":
      return "The reason is too long.";
    case "invalid_origin":
    case "cross_site_request":
    case "invalid_content_type":
    case "method_not_allowed":
      return "The request was blocked for security reasons. Reload the page and try again.";
    case "internal_error":
      return "Something went wrong on the server. Try again.";
    default:
      return `The request failed (HTTP ${httpStatus}).`;
  }
}

function successMessage(kind: string, action: PendingAction): string {
  switch (kind) {
    case "approved":
      return "Approved and listed. Ingestion has been queued.";
    case "dismissed":
      return "Dismissed. The repository is hidden from the public catalog.";
    case "deferred":
      return "Deferred. The repository stays pending and hidden.";
    case "overridden":
      return action === "override" ? "Override saved." : "Decision saved.";
    case "already":
      return "No change — this repository was already in that state.";
    default:
      return "Decision saved.";
  }
}

export function AdminReviewActions({
  repoId,
  repoName,
  reviewState,
  status,
}: AdminReviewActionsProps) {
  const router = useRouter();
  const [pending, setPending] = useState<PendingAction>(null);
  const [feedback, setFeedback] = useState<Feedback | null>(null);

  async function send(
    form: HTMLFormElement,
    action: Exclude<PendingAction, null>,
    payload: Record<string, unknown>,
  ): Promise<void> {
    if (pending !== null) return;
    setPending(action);
    setFeedback(null);
    try {
      const response = await fetch("/api/admin/review", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
      let raw: unknown = null;
      try {
        raw = (await response.json()) as unknown;
      } catch {
        raw = null;
      }
      const record = asRecord(raw);
      if (!response.ok || record === null || record.ok !== true) {
        const errorCode = typeof record?.error === "string" ? record.error : "unknown";
        const serverMessage = typeof record?.message === "string" ? record.message : undefined;
        const fields = Array.isArray(record?.fields)
          ? record.fields.filter((field): field is string => typeof field === "string")
          : [];
        setFeedback({
          kind: "error",
          message: errorMessage(errorCode, serverMessage, fields, response.status),
        });
        return;
      }
      const kind = typeof record.kind === "string" ? record.kind : "";
      setFeedback({ kind: "success", message: successMessage(kind, action) });
      form.reset();
      router.refresh();
    } catch {
      setFeedback({
        kind: "error",
        message: "Network error — check your connection and try again.",
      });
    } finally {
      setPending(null);
    }
  }

  async function handleApprove(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (pending !== null) return;
    const form = event.currentTarget;
    const reason = String(new FormData(form).get("reason") ?? "").trim();
    await send(form, "approve", {
      action: "approve",
      repoId,
      ...(reason.length > 0 ? { reason } : {}),
    });
  }

  async function handleDismiss(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (pending !== null) return;
    const form = event.currentTarget;
    const reason = String(new FormData(form).get("reason") ?? "").trim();
    if (reason.length === 0) {
      setFeedback({ kind: "error", message: "A reason is required to dismiss a repository." });
      return;
    }
    await send(form, "dismiss", { action: "dismiss", repoId, reason });
  }

  async function handleDefer(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (pending !== null) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    const reason = String(data.get("reason") ?? "").trim();
    const localValue = String(data.get("deferUntil") ?? "").trim();
    if (reason.length === 0) {
      setFeedback({ kind: "error", message: "A reason is required to defer a repository." });
      return;
    }
    if (localValue.length === 0) {
      setFeedback({ kind: "error", message: "Choose a date and time to defer until." });
      return;
    }
    const when = new Date(localValue);
    if (Number.isNaN(when.getTime())) {
      setFeedback({ kind: "error", message: "Choose a valid date and time." });
      return;
    }
    if (when.getTime() <= Date.now()) {
      setFeedback({ kind: "error", message: "The defer time must be in the future." });
      return;
    }
    await send(form, "defer", {
      action: "defer",
      repoId,
      reason,
      deferUntil: when.toISOString(),
    });
  }

  async function handleOverride(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (pending !== null) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    const decision = String(data.get("decision") ?? "");
    const reason = String(data.get("reason") ?? "").trim();
    if (decision !== "approved" && decision !== "dismissed") {
      setFeedback({ kind: "error", message: "Choose a decision to override." });
      return;
    }
    if (reason.length === 0) {
      setFeedback({ kind: "error", message: "A reason is required for an override." });
      return;
    }
    await send(form, "override", { action: "override", repoId, decision, reason });
  }

  const busy = pending !== null;
  const isDismissed = reviewState === "dismissed";
  const isListedAndApproved = reviewState === "approved" && status === "listed";

  return (
    <section className="admin-actions" aria-label={`Review actions for ${repoName}`}>
      <div className="admin-forms">
        {!isDismissed && !isListedAndApproved ? (
          <form className="admin-form" aria-label={`Approve ${repoName}`} onSubmit={handleApprove}>
            <h4>Approve</h4>
            <label className="admin-field">
              Reason (optional)
              <input type="text" name="reason" maxLength={MAX_REASON_LENGTH} autoComplete="off" />
            </label>
            <button type="submit" className="btn btn-primary" disabled={busy}>
              {pending === "approve" ? "Approving…" : "Approve and list"}
            </button>
          </form>
        ) : null}

        {!isDismissed ? (
          <form className="admin-form" aria-label={`Dismiss ${repoName}`} onSubmit={handleDismiss}>
            <h4>Dismiss</h4>
            <label className="admin-field">
              Reason (required)
              <textarea
                name="reason"
                required
                rows={2}
                maxLength={MAX_REASON_LENGTH}
                placeholder="Why is this repository not a fit?"
              />
            </label>
            <button type="submit" className="btn" disabled={busy}>
              {pending === "dismiss" ? "Dismissing…" : "Dismiss"}
            </button>
          </form>
        ) : null}

        {reviewState === "pending" ? (
          <form className="admin-form" aria-label={`Defer ${repoName}`} onSubmit={handleDefer}>
            <h4>Defer</h4>
            <label className="admin-field">
              Reason (required)
              <textarea
                name="reason"
                required
                rows={2}
                maxLength={MAX_REASON_LENGTH}
                placeholder="What should be checked before deciding?"
              />
            </label>
            <label className="admin-field">
              Defer until
              <input type="datetime-local" name="deferUntil" required />
            </label>
            <button type="submit" className="btn" disabled={busy}>
              {pending === "defer" ? "Deferring…" : "Defer review"}
            </button>
          </form>
        ) : null}
      </div>

      {isDismissed ? (
        <p className="admin-hint">
          Dismissed repositories stay hidden and can only be changed with an override.
        </p>
      ) : null}

      <details
        className={isDismissed ? "admin-override admin-override-prominent" : "admin-override"}
        open={isDismissed ? true : undefined}
      >
        <summary>{isDismissed ? "Override dismissal" : "Override decision"}</summary>
        <form className="admin-form" aria-label={`Override ${repoName}`} onSubmit={handleOverride}>
          <label className="admin-field">
            Decision
            <select name="decision" defaultValue="approved" required>
              <option value="approved">Approve and list</option>
              <option value="dismissed">Dismiss</option>
            </select>
          </label>
          <label className="admin-field">
            Override reason (required)
            <textarea
              name="reason"
              required
              rows={2}
              maxLength={MAX_REASON_LENGTH}
              placeholder="Why is this overriding the normal review flow?"
            />
          </label>
          <button type="submit" className="btn" disabled={busy}>
            {pending === "override" ? "Saving…" : "Save override"}
          </button>
        </form>
      </details>

      <p
        className={
          feedback === null
            ? "admin-status"
            : feedback.kind === "error"
              ? "admin-status admin-status-error"
              : "admin-status admin-status-success"
        }
        role="status"
        aria-live="polite"
      >
        {feedback?.message ?? ""}
      </p>
    </section>
  );
}
