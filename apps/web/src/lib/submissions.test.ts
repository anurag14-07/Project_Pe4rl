import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  createSubmission: vi.fn(),
}));

vi.mock("@osquest/db", () => ({ createSubmission: mocks.createSubmission }));

import type { SubmissionRecord } from "@osquest/db";
import {
  type ExecuteSubmissionInput,
  executeSubmissionAction,
  parseSubmissionRequest,
  type SubmissionAction,
} from "./submissions";

const ACTOR_ID = "22222222-2222-4222-8222-222222222222";
const NOW = new Date("2026-12-21T12:00:00.000Z");
const DESCRIPTION =
  "A welcoming TypeScript project with clear contributor docs and starter issues.";

function body(overrides: Record<string, unknown> = {}) {
  return {
    projectName: "  Starter Kit  ",
    repoUrl: "  https://github.com/OctoCat/Starter-Kit/  ",
    description: `  ${DESCRIPTION}  `,
    wantedSupport: "  Help reviewing starter issues and documentation.  ",
    ...overrides,
  };
}

beforeEach(() => {
  mocks.createSubmission.mockReset();
});

describe("parseSubmissionRequest", () => {
  it("normalizes the URL and maps the description to the stored pitch", () => {
    expect(parseSubmissionRequest(body())).toEqual({
      ok: true,
      action: {
        projectName: "Starter Kit",
        repoUrl: "https://github.com/octocat/starter-kit",
        pitch: DESCRIPTION,
        wantedSupport: "Help reviewing starter issues and documentation.",
      },
    });
  });

  it("rejects extra keys, missing fields and non-object bodies", () => {
    expect(parseSubmissionRequest(body({ extra: true }))).toEqual({
      ok: false,
      fields: ["(root)"],
    });
    expect(parseSubmissionRequest(null)).toEqual({ ok: false, fields: ["(root)"] });
    expect(parseSubmissionRequest({ projectName: "x" })).toMatchObject({
      ok: false,
      fields: expect.arrayContaining(["repoUrl", "description", "wantedSupport"]),
    });
    expect(parseSubmissionRequest(body({ description: 42 }))).toMatchObject({
      ok: false,
      fields: ["description"],
    });
  });

  it("validates the project name, GitHub link, description and support request", () => {
    for (const projectName of ["", "a", "x".repeat(81)]) {
      expect(parseSubmissionRequest(body({ projectName }))).toMatchObject({
        ok: false,
        fields: ["projectName"],
      });
    }

    for (const repoUrl of [
      "",
      "https://example.com/owner/repo",
      "https://github.com/owner/repo/tree/main",
      "https://github.com/owner/repo?tab=readme",
      "https://github.com/owner/repo.git",
    ]) {
      const parsed = parseSubmissionRequest(body({ repoUrl }));
      expect(parsed.ok).toBe(false);
      if (!parsed.ok) {
        expect(parsed.fields).toEqual(["repoUrl"]);
        expect(parsed.message).toBeTruthy();
      }
    }

    for (const description of ["", "too short", "x".repeat(1501)]) {
      expect(parseSubmissionRequest(body({ description }))).toMatchObject({
        ok: false,
        fields: ["description"],
      });
    }

    for (const wantedSupport of ["", "short", "x".repeat(1001)]) {
      expect(parseSubmissionRequest(body({ wantedSupport }))).toMatchObject({
        ok: false,
        fields: ["wantedSupport"],
      });
    }
  });
});

describe("executeSubmissionAction", () => {
  const action: SubmissionAction = {
    projectName: "Starter Kit",
    repoUrl: "https://github.com/octocat/starter-kit",
    pitch: DESCRIPTION,
    wantedSupport: "Help reviewing starter issues and documentation.",
  };
  const base: Omit<ExecuteSubmissionInput, "action"> = {
    db: {} as never,
    actorId: ACTOR_ID,
    now: NOW,
  };
  const submission = {
    id: "11111111-1111-4111-8111-111111111111",
  } as SubmissionRecord;

  it("persists the queued submission without the maintainer declaration", async () => {
    mocks.createSubmission.mockResolvedValue({ kind: "created", submission });
    const outcome = await executeSubmissionAction({ ...base, action });
    expect(mocks.createSubmission).toHaveBeenCalledWith(base.db, {
      userId: ACTOR_ID,
      repoUrl: action.repoUrl,
      pitch: action.pitch,
      projectName: action.projectName,
      wantedSupport: action.wantedSupport,
      submitterDeclaredMaintainer: false,
      now: NOW,
    });
    expect(outcome).toEqual({
      status: 201,
      body: { ok: true, kind: "created", submission },
    });
  });

  it("maps ownership and URL failures to 403/400", async () => {
    mocks.createSubmission.mockResolvedValueOnce({
      kind: "not_owner",
      message: "You do not own this repository.",
    });
    expect(await executeSubmissionAction({ ...base, action })).toEqual({
      status: 403,
      body: {
        ok: false,
        error: "not_owner",
        message: "You do not own this repository.",
      },
    });

    mocks.createSubmission.mockResolvedValueOnce({
      kind: "invalid_repo_url",
      error: "Use the format https://github.com/owner/repo.",
    });
    expect(await executeSubmissionAction({ ...base, action })).toEqual({
      status: 400,
      body: {
        ok: false,
        error: "invalid_repo_url",
        message: "Use the format https://github.com/owner/repo.",
      },
    });
  });

  it("maps duplicate, limit and account failures", async () => {
    mocks.createSubmission.mockResolvedValueOnce({ kind: "already_pending" });
    expect(await executeSubmissionAction({ ...base, action })).toMatchObject({
      status: 409,
      body: { ok: false, error: "already_pending" },
    });

    mocks.createSubmission.mockResolvedValueOnce({ kind: "already_listed" });
    expect(await executeSubmissionAction({ ...base, action })).toMatchObject({
      status: 409,
      body: { ok: false, error: "already_listed" },
    });

    mocks.createSubmission.mockResolvedValueOnce({ kind: "limit_reached", limit: "pending_limit" });
    expect(await executeSubmissionAction({ ...base, action })).toMatchObject({
      status: 429,
      body: { ok: false, error: "limit_reached", limit: "pending_limit" },
    });

    mocks.createSubmission.mockResolvedValueOnce({ kind: "limit_reached", limit: "daily_limit" });
    expect(await executeSubmissionAction({ ...base, action })).toMatchObject({
      status: 429,
      body: { ok: false, error: "limit_reached", limit: "daily_limit" },
    });

    mocks.createSubmission.mockResolvedValueOnce({ kind: "user_not_found" });
    expect(await executeSubmissionAction({ ...base, action })).toMatchObject({
      status: 401,
      body: { ok: false, error: "unauthenticated" },
    });

    mocks.createSubmission.mockResolvedValueOnce({ kind: "user_banned" });
    expect(await executeSubmissionAction({ ...base, action })).toMatchObject({
      status: 403,
      body: { ok: false, error: "banned" },
    });
  });
});
