import { describe, expect, it } from "vitest";
import {
  formatUtcDateTime,
  SUBMISSION_CHECK_LABELS,
  SUBMISSION_STATUS_LABELS,
  submissionStatusSummary,
  truncateText,
} from "./submission-display";

describe("submission-display helpers", () => {
  it("formats dates deterministically in UTC and handles null", () => {
    expect(formatUtcDateTime(new Date("2026-12-19T12:34:00.000Z"))).toBe(
      "Dec 19, 2026, 12:34 PM UTC",
    );
    expect(formatUtcDateTime(null)).toBe("—");
  });

  it("truncates long text with an ellipsis and leaves short text alone", () => {
    expect(truncateText("hello", 10)).toBe("hello");
    expect(truncateText("hello world", 6)).toBe("hello…");
    expect(truncateText("hello", 0)).toBe("…");
  });

  it("maps every status and check state to a readable label", () => {
    expect(SUBMISSION_STATUS_LABELS).toEqual({
      pending: "Pending",
      approved: "Approved",
      rejected: "Rejected",
      auto_rejected: "Auto-rejected",
    });
    expect(SUBMISSION_CHECK_LABELS).toEqual({
      queued: "Queued",
      checking: "Checking",
      checked: "Checked",
      failed: "Failed",
    });
  });

  it("summarizes pending check states, rejections and approval", () => {
    const base = {
      status: "pending" as const,
      checkState: "queued" as const,
      checkError: null,
      rejectReason: null,
    };
    expect(submissionStatusSummary(base)).toContain("Waiting");
    expect(submissionStatusSummary({ ...base, checkState: "checking" })).toContain("running");
    expect(
      submissionStatusSummary({
        ...base,
        checkState: "failed",
        checkError: "GitHub timeout",
      }),
    ).toContain("GitHub timeout");
    expect(submissionStatusSummary({ ...base, checkState: "checked" })).toContain(
      "waiting for curator review",
    );
    expect(
      submissionStatusSummary({
        status: "rejected",
        checkState: "checked",
        checkError: null,
        rejectReason: "Not a fit",
      }),
    ).toBe("Rejected by a curator.");
    expect(
      submissionStatusSummary({
        status: "rejected",
        checkState: "checked",
        checkError: null,
        rejectReason: null,
      }),
    ).toBe("Rejected by a curator.");
    expect(
      submissionStatusSummary({
        status: "auto_rejected",
        checkState: "checked",
        checkError: null,
        rejectReason: "No license file was found.",
      }),
    ).toContain("No license file was found.");
    expect(
      submissionStatusSummary({
        status: "auto_rejected",
        checkState: "checked",
        checkError: null,
        rejectReason: null,
      }),
    ).toBe("Automatically rejected.");
    expect(
      submissionStatusSummary({
        status: "approved",
        checkState: "checked",
        checkError: null,
        rejectReason: null,
      }),
    ).toContain("Approved");
  });
});
