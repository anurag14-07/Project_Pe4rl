import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  approveSubmission: vi.fn(),
  rejectSubmission: vi.fn(),
}));

vi.mock("@osquest/db", () => mocks);

import type { SubmissionRecord } from "@osquest/db";
import {
  type AdminSubmissionAction,
  executeAdminSubmissionAction,
  parseAdminSubmissionAction,
} from "./admin-submissions";

const SUBMISSION_ID = "11111111-1111-4111-8111-111111111111";
const ACTOR_ID = "22222222-2222-4222-8222-222222222222";
const NOW = new Date("2026-12-21T12:00:00.000Z");

const SUBMISSION = { id: SUBMISSION_ID } as SubmissionRecord;

beforeEach(() => {
  mocks.approveSubmission.mockReset();
  mocks.rejectSubmission.mockReset();
});

describe("parseAdminSubmissionAction", () => {
  it("requires a 5-2000 character decision message for approve", () => {
    expect(
      parseAdminSubmissionAction({
        action: "approve",
        submissionId: SUBMISSION_ID,
        message: "  Welcome to MUGEN, your repo is listed.  ",
      }),
    ).toEqual({
      ok: true,
      action: {
        action: "approve",
        submissionId: SUBMISSION_ID,
        message: "Welcome to MUGEN, your repo is listed.",
        curatedSummary: null,
        difficultyHint: null,
        difficultyHintIssueCount: null,
      },
    });

    expect(
      parseAdminSubmissionAction({
        action: "approve",
        submissionId: SUBMISSION_ID,
        message: "Selected!",
        curatedSummary: "  Great starter project  ",
        difficultyHint: "easy",
        difficultyHintIssueCount: 4,
      }),
    ).toEqual({
      ok: true,
      action: {
        action: "approve",
        submissionId: SUBMISSION_ID,
        message: "Selected!",
        curatedSummary: "Great starter project",
        difficultyHint: "easy",
        difficultyHintIssueCount: 4,
      },
    });

    for (const message of [undefined, "", "   ", "no", "x".repeat(2001)]) {
      const parsed = parseAdminSubmissionAction({
        action: "approve",
        submissionId: SUBMISSION_ID,
        ...(message !== undefined ? { message } : {}),
      });
      expect(parsed).toMatchObject({ ok: false });
      if (!parsed.ok) expect(parsed.fields).toContain("message");
    }
  });

  it("requires a decision message for reject and rejects the old reason key", () => {
    expect(
      parseAdminSubmissionAction({
        action: "reject",
        submissionId: SUBMISSION_ID,
        message: "  Not enough documentation yet.  ",
      }),
    ).toEqual({
      ok: true,
      action: {
        action: "reject",
        submissionId: SUBMISSION_ID,
        message: "Not enough documentation yet.",
      },
    });

    expect(
      parseAdminSubmissionAction({
        action: "reject",
        submissionId: SUBMISSION_ID,
        reason: "Not a fit",
      }),
    ).toEqual({ ok: false, fields: ["message", "(root)"] });
  });
});

describe("executeAdminSubmissionAction", () => {
  const base = { db: {} as never, actorId: ACTOR_ID, now: NOW, siteUrl: "https://mugen.test" };

  it("passes the required message to approve and maps success", async () => {
    mocks.approveSubmission.mockResolvedValue({
      kind: "approved",
      submission: SUBMISSION,
      repoId: "33333333-3333-4333-8333-333333333333",
      outboxQueued: true,
    });
    const action: AdminSubmissionAction = {
      action: "approve",
      submissionId: SUBMISSION_ID,
      message: "Welcome to MUGEN.",
      curatedSummary: "Curated",
      difficultyHint: null,
      difficultyHintIssueCount: null,
    };
    const outcome = await executeAdminSubmissionAction({ ...base, action });
    expect(mocks.approveSubmission).toHaveBeenCalledWith(base.db, {
      submissionId: SUBMISSION_ID,
      actorId: ACTOR_ID,
      message: "Welcome to MUGEN.",
      now: NOW,
      curatedSummary: "Curated",
      difficultyHint: null,
      difficultyHintIssueCount: null,
    });
    expect(outcome).toEqual({
      status: 200,
      body: {
        ok: true,
        kind: "approved",
        submission: SUBMISSION,
        repoId: "33333333-3333-4333-8333-333333333333",
        outboxQueued: true,
      },
    });
  });

  it("passes the required message to reject and maps success/conflicts", async () => {
    mocks.rejectSubmission.mockResolvedValueOnce({ kind: "rejected", submission: SUBMISSION });
    const action: AdminSubmissionAction = {
      action: "reject",
      submissionId: SUBMISSION_ID,
      message: "Needs more documentation.",
    };
    expect(await executeAdminSubmissionAction({ ...base, action })).toEqual({
      status: 200,
      body: { ok: true, kind: "rejected", submission: SUBMISSION },
    });
    expect(mocks.rejectSubmission).toHaveBeenCalledWith(base.db, {
      submissionId: SUBMISSION_ID,
      actorId: ACTOR_ID,
      message: "Needs more documentation.",
      now: NOW,
    });

    mocks.rejectSubmission.mockResolvedValueOnce({
      kind: "conflict",
      reason: "An approved submission cannot be rejected.",
    });
    expect(await executeAdminSubmissionAction({ ...base, action })).toEqual({
      status: 409,
      body: {
        ok: false,
        error: "conflict",
        message: "An approved submission cannot be rejected.",
      },
    });
  });
});
