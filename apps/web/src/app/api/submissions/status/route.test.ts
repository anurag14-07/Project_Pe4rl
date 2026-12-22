import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getClaimActor: vi.fn(),
  getDb: vi.fn(() => ({ db: {} })),
  getSubmissionStatusForUser: vi.fn(),
  logRouteFailure: vi.fn(),
}));

vi.mock("@/lib/claim-auth", () => ({ getClaimActor: mocks.getClaimActor }));
vi.mock("@/lib/db", () => ({ getDb: mocks.getDb }));
vi.mock("@osquest/db", () => ({
  getSubmissionStatusForUser: mocks.getSubmissionStatusForUser,
}));
vi.mock("@/lib/logger", () => ({ logRouteFailure: mocks.logRouteFailure }));

import { GET } from "./route";

const USER_ID = "11111111-1111-4111-8111-111111111111";
const SUBMISSION_ID = "22222222-2222-4222-8222-222222222222";
const NOW = new Date("2026-12-21T12:00:00.000Z");
const AUTHENTICATED = {
  kind: "authenticated" as const,
  actor: { id: USER_ID, login: "octocat", githubId: "1" },
};

function request(id: string | null = SUBMISSION_ID): Request {
  const url = new URL("https://mugen.test/api/submissions/status");
  if (id !== null) url.searchParams.set("id", id);
  return new Request(url);
}

beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockReset();
  mocks.getDb.mockReturnValue({ db: {} });
  mocks.getClaimActor.mockResolvedValue(AUTHENTICATED);
});

describe("GET /api/submissions/status", () => {
  it("requires a signed-in, non-banned account", async () => {
    mocks.getClaimActor.mockResolvedValueOnce({ kind: "unauthenticated" });
    const signedOut = await GET(request());
    expect(signedOut.status).toBe(401);
    expect(await signedOut.json()).toEqual({ ok: false, error: "unauthenticated" });

    mocks.getClaimActor.mockResolvedValueOnce({ kind: "banned" });
    const banned = await GET(request());
    expect(banned.status).toBe(403);
    expect(await banned.json()).toEqual({ ok: false, error: "banned" });
    expect(mocks.getSubmissionStatusForUser).not.toHaveBeenCalled();
  });

  it("rejects missing or malformed submission ids before querying", async () => {
    for (const id of [null, "", "not-a-uuid"]) {
      const response = await GET(request(id));
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ ok: false, error: "invalid_request" });
    }
    expect(mocks.getSubmissionStatusForUser).not.toHaveBeenCalled();
  });

  it("returns 404 for submissions the owner cannot see", async () => {
    mocks.getSubmissionStatusForUser.mockResolvedValue(null);
    const response = await GET(request());
    expect(response.status).toBe(404);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ ok: false, error: "not_found" });
    expect(mocks.getSubmissionStatusForUser).toHaveBeenCalledWith(
      { db: {} },
      {
        submissionId: SUBMISSION_ID,
        userId: USER_ID,
      },
    );
  });

  it("serializes the owner-scoped status and decision message", async () => {
    mocks.getSubmissionStatusForUser.mockResolvedValue({
      id: SUBMISSION_ID,
      projectName: "Starter Kit",
      status: "rejected",
      checkState: "checked",
      rejectReason: "Needs more docs.",
      decisionMessage: "Add contributor docs and resubmit.",
      updatedAt: NOW,
    });
    const response = await GET(request());
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({
      ok: true,
      submission: {
        id: SUBMISSION_ID,
        projectName: "Starter Kit",
        status: "rejected",
        checkState: "checked",
        rejectReason: "Needs more docs.",
        decisionMessage: "Add contributor docs and resubmit.",
        updatedAt: NOW.toISOString(),
      },
    });
  });

  it("logs unexpected failures and returns a generic 500", async () => {
    const failure = new Error("db down");
    mocks.getSubmissionStatusForUser.mockRejectedValue(failure);
    const response = await GET(request());
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ ok: false, error: "internal_error" });
    expect(mocks.logRouteFailure).toHaveBeenCalledWith("/api/submissions/status", failure);
  });
});
