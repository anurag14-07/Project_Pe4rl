import type { SubmissionCheckState, SubmissionRecord, SubmissionStatus } from "@osquest/db";

/** Shared labels and deterministic UTC formatting for submission/admin views. */

export const SUBMISSION_STATUS_LABELS: Readonly<Record<SubmissionStatus, string>> = {
  pending: "Pending",
  approved: "Approved",
  rejected: "Rejected",
  auto_rejected: "Auto-rejected",
};

export const SUBMISSION_CHECK_LABELS: Readonly<Record<SubmissionCheckState, string>> = {
  queued: "Queued",
  checking: "Checking",
  checked: "Checked",
  failed: "Failed",
};

export function formatUtcDateTime(value: Date | null): string {
  if (value === null) return "—";
  const formatted = new Intl.DateTimeFormat("en", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "UTC",
  }).format(value);
  return `${formatted} UTC`;
}

export function truncateText(text: string, max: number): string {
  if (text.length <= max) return text;
  return `${text.slice(0, Math.max(0, max - 1))}…`;
}

export function submissionStatusSummary(
  submission: Pick<SubmissionRecord, "status" | "checkState" | "checkError" | "rejectReason">,
): string {
  switch (submission.status) {
    case "pending":
      if (submission.checkState === "queued") {
        return "Waiting for automated repository checks to start.";
      }
      if (submission.checkState === "checking") {
        return "Automated repository checks are running.";
      }
      if (submission.checkState === "failed") {
        return `Automated repository checks failed${
          submission.checkError !== null ? `: ${submission.checkError}` : "."
        }`;
      }
      return "Automated checks passed; waiting for curator review.";
    case "approved":
      return "Approved and listed by a curator.";
    case "rejected":
      return submission.rejectReason !== null
        ? `Rejected by a curator: ${submission.rejectReason}`
        : "Rejected by a curator.";
    case "auto_rejected":
      return submission.rejectReason !== null
        ? `Automatically rejected: ${submission.rejectReason}`
        : "Automatically rejected.";
  }
}
