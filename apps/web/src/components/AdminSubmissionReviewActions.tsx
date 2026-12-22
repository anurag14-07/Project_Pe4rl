"use client";

import {
  SUBMISSION_DECISION_MESSAGE_MAX_LENGTH,
  SUBMISSION_DECISION_MESSAGE_MIN_LENGTH,
  submissionDecisionMessageSchema,
} from "@osquest/core";
import type { SubmissionCheckState } from "@osquest/db";
import { useRouter } from "next/navigation";
import { type FormEvent, useState } from "react";

const MAX_SUMMARY_LENGTH = 10_000;
const DEFAULT_HINT_ISSUES = 3;
const MIN_HINT_ISSUES = 1;
const MAX_HINT_ISSUES = 500;

type DifficultyHint = "easy" | "medium" | "hard";

interface Feedback {
  readonly kind: "success" | "error";
  readonly message: string;
}

interface AdminSubmissionReviewActionsProps {
  readonly submissionId: string;
  readonly fullName: string;
  readonly checkState: SubmissionCheckState;
  readonly initialSummary: string;
  readonly initialDifficulty: DifficultyHint | null;
  readonly initialIssueCount: number | null;
}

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
      return "Your account does not have submission review access.";
    case "not_found":
      return "Submission not found. It may have been removed.";
    case "conflict":
      return serverMessage !== undefined && serverMessage.length > 0
        ? serverMessage
        : "This action conflicts with the submission's current state.";
    case "invalid_body":
      return fields.includes("message")
        ? `Decision message must be ${SUBMISSION_DECISION_MESSAGE_MIN_LENGTH}-${SUBMISSION_DECISION_MESSAGE_MAX_LENGTH} characters.`
        : fields.length > 0
          ? `Check the form fields: ${fields.join(", ")}.`
          : "Check the form and try again.";
    case "invalid_json":
      return "The request could not be read. Reload the page and try again.";
    case "payload_too_large":
      return "The message or summary is too long.";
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

export function AdminSubmissionReviewActions({
  submissionId,
  fullName,
  checkState,
  initialSummary,
  initialDifficulty,
  initialIssueCount,
}: AdminSubmissionReviewActionsProps) {
  const router = useRouter();
  const [summary, setSummary] = useState(initialSummary);
  const [message, setMessage] = useState("");
  const [difficulty, setDifficulty] = useState<DifficultyHint | "">(initialDifficulty ?? "");
  const [issueCount, setIssueCount] = useState(String(initialIssueCount ?? DEFAULT_HINT_ISSUES));
  const [pending, setPending] = useState<"approve" | "reject" | null>(null);
  const [feedback, setFeedback] = useState<Feedback | null>(null);

  function readDecisionMessage(): string | null {
    const parsed = submissionDecisionMessageSchema.safeParse(message);
    if (!parsed.success) {
      setFeedback({
        kind: "error",
        message:
          parsed.error.issues[0]?.message ??
          `Decision message must be ${SUBMISSION_DECISION_MESSAGE_MIN_LENGTH}-${SUBMISSION_DECISION_MESSAGE_MAX_LENGTH} characters.`,
      });
      return null;
    }
    return parsed.data;
  }

  async function send(
    action: "approve" | "reject",
    payload: Record<string, unknown>,
  ): Promise<void> {
    if (pending !== null) return;
    setPending(action);
    setFeedback(null);
    try {
      const response = await fetch("/api/admin/submissions", {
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
      if (kind === "already") {
        setFeedback({
          kind: "success",
          message: "No change — this submission was already decided.",
        });
      } else if (action === "approve") {
        setFeedback({
          kind: "success",
          message:
            "Selected and listed. Ingestion has been queued and the owner was notified in their in-app inbox.",
        });
        setMessage("");
      } else {
        setFeedback({
          kind: "success",
          message: "Rejected. The owner was notified in their in-app inbox.",
        });
        setMessage("");
      }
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
    if (checkState !== "checked") {
      setFeedback({
        kind: "error",
        message: "Selection unlocks after the automated repository check completes.",
      });
      return;
    }
    const decisionMessage = readDecisionMessage();
    if (decisionMessage === null) return;
    let issueCountValue: number | null = null;
    if (difficulty !== "") {
      const parsedCount = Number(issueCount);
      if (
        !Number.isInteger(parsedCount) ||
        parsedCount < MIN_HINT_ISSUES ||
        parsedCount > MAX_HINT_ISSUES
      ) {
        setFeedback({
          kind: "error",
          message: `Issue count must be a whole number from ${MIN_HINT_ISSUES} to ${MAX_HINT_ISSUES}.`,
        });
        return;
      }
      issueCountValue = parsedCount;
    }
    const trimmedSummary = summary.trim();
    await send("approve", {
      action: "approve",
      submissionId,
      message: decisionMessage,
      curatedSummary: trimmedSummary.length > 0 ? trimmedSummary : null,
      difficultyHint: difficulty === "" ? null : difficulty,
      difficultyHintIssueCount: difficulty === "" ? null : issueCountValue,
    });
  }

  async function handleReject(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (pending !== null) return;
    const decisionMessage = readDecisionMessage();
    if (decisionMessage === null) return;
    await send("reject", { action: "reject", submissionId, message: decisionMessage });
  }

  const busy = pending !== null;
  const approvalReady = checkState === "checked";

  return (
    <section className="admin-actions" aria-label={`Curator decision for ${fullName}`}>
      <label className="admin-field">
        Decision message (required)
        <textarea
          name="message"
          required
          rows={4}
          minLength={SUBMISSION_DECISION_MESSAGE_MIN_LENGTH}
          maxLength={SUBMISSION_DECISION_MESSAGE_MAX_LENGTH}
          value={message}
          onChange={(event) => setMessage(event.target.value)}
          placeholder="Write the message the owner receives in their MUGEN inbox."
        />
      </label>
      <p className="admin-hint">
        The owner receives this message as an in-app notification.{" "}
        {SUBMISSION_DECISION_MESSAGE_MIN_LENGTH}–{SUBMISSION_DECISION_MESSAGE_MAX_LENGTH}{" "}
        characters.
      </p>

      <div className="admin-forms admin-forms-decision">
        <form className="admin-form" aria-label={`Select ${fullName}`} onSubmit={handleApprove}>
          <h3>Select &amp; notify owner</h3>
          {!approvalReady ? (
            <p className="admin-hint">
              Selection unlocks after the automated repository check completes. You can still reject
              the submission with a message.
            </p>
          ) : null}
          <label className="admin-field">
            Curated summary (optional)
            <textarea
              name="curatedSummary"
              rows={4}
              maxLength={MAX_SUMMARY_LENGTH}
              value={summary}
              onChange={(event) => setSummary(event.target.value)}
              placeholder="Editorial summary shown on the repository page."
            />
          </label>
          <label className="admin-field">
            Manual difficulty hint (optional)
            <select
              name="difficultyHint"
              value={difficulty}
              onChange={(event) => setDifficulty(event.target.value as DifficultyHint | "")}
            >
              <option value="">No manual override</option>
              <option value="easy">Easy</option>
              <option value="medium">Medium</option>
              <option value="hard">Hard</option>
            </select>
          </label>
          <label className="admin-field">
            Apply hint to first N issues
            <input
              type="number"
              name="difficultyHintIssueCount"
              min={MIN_HINT_ISSUES}
              max={MAX_HINT_ISSUES}
              step={1}
              value={issueCount}
              disabled={difficulty === ""}
              onChange={(event) => setIssueCount(event.target.value)}
            />
          </label>
          <p className="admin-hint">
            A manual hint rates the first issues during sync and takes precedence over AI ratings.
            Leave it off to use the default rating flow.
          </p>
          <button type="submit" className="btn btn-primary" disabled={busy || !approvalReady}>
            {pending === "approve" ? "Selecting…" : "Select & notify owner"}
          </button>
        </form>

        <form className="admin-form" aria-label={`Reject ${fullName}`} onSubmit={handleReject}>
          <h3>Reject &amp; notify owner</h3>
          <p className="admin-hint">
            The repository stays out of the Recommendations catalog. The decision message above is
            sent to the owner as an in-app notification.
          </p>
          <button type="submit" className="btn" disabled={busy}>
            {pending === "reject" ? "Rejecting…" : "Reject & notify owner"}
          </button>
        </form>
      </div>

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
