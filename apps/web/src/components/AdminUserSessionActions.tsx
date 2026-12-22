"use client";

import { useRouter } from "next/navigation";
import { type FormEvent, useState } from "react";

interface Feedback {
  readonly kind: "success" | "error";
  readonly message: string;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function errorMessage(code: string, httpStatus: number): string {
  switch (code) {
    case "unauthenticated":
      return "Your session has expired. Sign in again.";
    case "forbidden":
      return "Only administrators can sign out member sessions.";
    case "target_not_found":
      return "This account no longer exists.";
    case "cannot_revoke_self":
      return "You cannot sign out your own sessions from here. Use Sign out instead.";
    case "invalid_body":
      return "Check the form and try again.";
    case "invalid_json":
      return "The request could not be read. Reload the page and try again.";
    case "payload_too_large":
      return "The request is too large.";
    case "rate_limited":
      return "Too many admin actions right now. Wait a moment and try again.";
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

/**
 * Confirmed, admin-only session revocation for one member. The API deletes the
 * member's database session rows, audits the action and rejects self-revocation.
 * Session tokens never reach this component.
 */
export function AdminUserSessionActions({
  userId,
  login,
  activeSessionCount,
}: Readonly<{ userId: string; login: string; activeSessionCount: number }>) {
  const router = useRouter();
  const [confirming, setConfirming] = useState(false);
  const [reason, setReason] = useState("");
  const [pending, setPending] = useState(false);
  const [feedback, setFeedback] = useState<Feedback | null>(null);

  async function handleSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (pending) return;
    setPending(true);
    setFeedback(null);
    const trimmedReason = reason.trim();
    try {
      const response = await fetch("/api/admin/users", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          action: "revoke_sessions",
          userId,
          ...(trimmedReason.length > 0 ? { reason: trimmedReason } : {}),
        }),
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
        setFeedback({ kind: "error", message: errorMessage(errorCode, response.status) });
        return;
      }
      const kind = typeof record.kind === "string" ? record.kind : "";
      const revokedCount = typeof record.revokedCount === "number" ? record.revokedCount : 0;
      setFeedback({
        kind: "success",
        message:
          kind === "already"
            ? `No change — @${login} had no stored session rows.`
            : `Signed out ${revokedCount} ${revokedCount === 1 ? "session" : "sessions"} for @${login}. They must sign in again.`,
      });
      setConfirming(false);
      setReason("");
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

  return (
    <section className="admin-danger-zone" aria-labelledby="admin-session-actions-heading">
      <div>
        <h2 id="admin-session-actions-heading">Sign out sessions</h2>
        <p className="admin-hint">
          Deletes every database session row for @{login} — {activeSessionCount} active now — and
          clears expired rows. The member must sign in with GitHub again. The action is audit-logged
          and cannot be undone.
        </p>
      </div>

      {confirming ? (
        <form
          className="admin-confirm"
          aria-label={`Confirm signing out sessions for ${login}`}
          onSubmit={handleSubmit}
        >
          <label className="admin-field">
            Reason (optional, stored in the audit log)
            <textarea
              name="reason"
              rows={2}
              maxLength={500}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              placeholder="Lost device, suspicious activity…"
            />
          </label>
          <div className="admin-confirm-actions">
            <button type="submit" className="btn admin-btn-danger" disabled={pending}>
              {pending ? "Signing out…" : "Confirm sign out"}
            </button>
            <button
              type="button"
              className="btn btn-ghost"
              disabled={pending}
              onClick={() => {
                setConfirming(false);
                setReason("");
              }}
            >
              Cancel
            </button>
          </div>
        </form>
      ) : (
        <button
          type="button"
          className="btn admin-btn-danger"
          onClick={() => {
            setFeedback(null);
            setConfirming(true);
          }}
        >
          Sign out sessions
        </button>
      )}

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
