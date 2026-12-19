import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  approveRepo: vi.fn(),
  dismissRepo: vi.fn(),
  deferRepo: vi.fn(),
  overrideRepo: vi.fn(),
}));

vi.mock("@osquest/db", () => mocks);

import type { RepoReviewRecord } from "@osquest/db";
import {
  ADMIN_REVIEW_MAX_BODY_BYTES,
  type AdminMutationRequestInput,
  executeAdminReviewAction,
  parseAdminReviewAction,
  readJsonBody,
  validateAdminMutationRequest,
} from "./admin-review";

const REPO_ID = "11111111-1111-4111-8111-111111111111";
const ACTOR_ID = "22222222-2222-4222-8222-222222222222";
const NOW = new Date("2026-12-19T12:00:00.000Z");
const SITE = "https://osquest.example";

function repo(overrides: Record<string, unknown> = {}): RepoReviewRecord {
  return { id: REPO_ID, fullName: "octocat/hello-world", ...overrides } as RepoReviewRecord;
}

beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockReset();
});

describe("validateAdminMutationRequest", () => {
  const base: AdminMutationRequestInput = {
    method: "POST",
    requestUrl: `${SITE}/api/admin/review`,
    siteUrl: SITE,
    origin: SITE,
    host: "osquest.example",
    secFetchSite: "same-origin",
    contentType: "application/json",
  };

  it("accepts a same-origin JSON POST", () => {
    expect(validateAdminMutationRequest(base)).toEqual({ ok: true });
  });

  it("accepts charset parameters, case-insensitive header values and absent Sec-Fetch-Site", () => {
    expect(
      validateAdminMutationRequest({
        ...base,
        contentType: "Application/JSON; charset=utf-8",
        secFetchSite: null,
        origin: "HTTPS://OSQUEST.EXAMPLE",
        host: "OSQUEST.EXAMPLE",
      }),
    ).toEqual({ ok: true });
    expect(validateAdminMutationRequest({ ...base, secFetchSite: "SAME-ORIGIN" })).toEqual({
      ok: true,
    });
  });

  it("rejects non-POST methods", () => {
    expect(validateAdminMutationRequest({ ...base, method: "GET" })).toEqual({
      ok: false,
      status: 405,
      error: "method_not_allowed",
    });
  });

  it("rejects missing or non-JSON content types", () => {
    for (const contentType of [
      null,
      "",
      "text/plain",
      "application/x-www-form-urlencoded",
      "multipart/form-data",
    ]) {
      expect(validateAdminMutationRequest({ ...base, contentType })).toEqual({
        ok: false,
        status: 415,
        error: "invalid_content_type",
      });
    }
  });

  it("rejects missing, null, malformed or non-canonical origins", () => {
    for (const origin of [
      null,
      "",
      "null",
      "not-a-url",
      "https://user:pass@osquest.example",
      "https://osquest.example/",
      "https://osquest.example/path",
      "https://osquest.example?a=1",
      "https://osquest.example:443",
    ]) {
      expect(validateAdminMutationRequest({ ...base, origin })).toMatchObject({
        ok: false,
        status: 403,
        error: "invalid_origin",
      });
    }
  });

  it("requires Origin to match the Host header", () => {
    expect(
      validateAdminMutationRequest({
        ...base,
        origin: "https://evil.example",
        secFetchSite: null,
      }),
    ).toEqual({ ok: false, status: 403, error: "invalid_origin" });

    expect(validateAdminMutationRequest({ ...base, host: null })).toEqual({
      ok: false,
      status: 403,
      error: "invalid_origin",
    });
    expect(validateAdminMutationRequest({ ...base, host: "other.example" })).toEqual({
      ok: false,
      status: 403,
      error: "invalid_origin",
    });
  });

  it("allows SITE_URL when a proxy rewrites the request URL, but rejects unrelated origins", () => {
    expect(
      validateAdminMutationRequest({
        ...base,
        requestUrl: "http://internal:3000/api/admin/review",
      }),
    ).toEqual({ ok: true });

    expect(
      validateAdminMutationRequest({
        ...base,
        requestUrl: "http://internal:3000/api/admin/review",
        siteUrl: "https://staging.example",
      }),
    ).toEqual({ ok: false, status: 403, error: "invalid_origin" });

    expect(
      validateAdminMutationRequest({
        ...base,
        requestUrl: "https://preview.example/api/admin/review",
        origin: "https://preview.example",
        host: "preview.example",
      }),
    ).toEqual({ ok: true });
  });

  it("rejects cross-site Sec-Fetch-Site values", () => {
    for (const secFetchSite of ["cross-site", "same-site", "none", "other"]) {
      expect(validateAdminMutationRequest({ ...base, secFetchSite })).toEqual({
        ok: false,
        status: 403,
        error: "cross_site_request",
      });
    }
  });

  it("rejects malformed request URLs", () => {
    expect(validateAdminMutationRequest({ ...base, requestUrl: "not a url" })).toEqual({
      ok: false,
      status: 403,
      error: "invalid_origin",
    });
  });
});

describe("readJsonBody", () => {
  it("parses a valid JSON body", async () => {
    const request = new Request("https://osquest.example/api/admin/review", {
      method: "POST",
      body: JSON.stringify({ action: "approve" }),
    });
    expect(await readJsonBody(request)).toEqual({ ok: true, value: { action: "approve" } });
  });

  it("rejects malformed JSON with 400", async () => {
    const request = new Request("https://osquest.example/api/admin/review", {
      method: "POST",
      body: "{not-json",
    });
    expect(await readJsonBody(request)).toEqual({
      ok: false,
      status: 400,
      error: "invalid_json",
    });
  });

  it("rejects declared and actual bodies over the byte limit with 413", async () => {
    const declared = new Request("https://osquest.example/api/admin/review", {
      method: "POST",
      headers: { "content-length": String(ADMIN_REVIEW_MAX_BODY_BYTES + 1) },
      body: "{}",
    });
    expect(await readJsonBody(declared)).toEqual({
      ok: false,
      status: 413,
      error: "payload_too_large",
    });

    const multiByte = new Request("https://osquest.example/api/admin/review", {
      method: "POST",
      body: '{"a":"é"}',
    });
    expect(multiByte.headers.get("content-length")).toBeNull();
    expect(await readJsonBody(multiByte, 9)).toEqual({
      ok: false,
      status: 413,
      error: "payload_too_large",
    });
    const multiByteWithinLimit = new Request("https://osquest.example/api/admin/review", {
      method: "POST",
      body: '{"a":"é"}',
    });
    expect(await readJsonBody(multiByteWithinLimit, 10)).toEqual({
      ok: true,
      value: { a: "é" },
    });
  });
});

describe("parseAdminReviewAction", () => {
  it("accepts approve with an optional reason and omits empty reasons", () => {
    expect(parseAdminReviewAction({ action: "approve", repoId: REPO_ID }, NOW)).toEqual({
      ok: true,
      action: { action: "approve", repoId: REPO_ID },
    });
    expect(
      parseAdminReviewAction({ action: "approve", repoId: REPO_ID, reason: "  looks good  " }, NOW),
    ).toEqual({
      ok: true,
      action: { action: "approve", repoId: REPO_ID, reason: "looks good" },
    });
    expect(
      parseAdminReviewAction({ action: "approve", repoId: REPO_ID, reason: "   " }, NOW),
    ).toEqual({
      ok: true,
      action: { action: "approve", repoId: REPO_ID },
    });
    expect(
      parseAdminReviewAction({ action: "approve", repoId: REPO_ID, reason: "x".repeat(1001) }, NOW),
    ).toMatchObject({ ok: false, fields: ["reason"] });
  });

  it("requires a non-empty trimmed reason for dismiss", () => {
    expect(
      parseAdminReviewAction(
        { action: "dismiss", repoId: REPO_ID, reason: "  duplicate submission  " },
        NOW,
      ),
    ).toEqual({
      ok: true,
      action: { action: "dismiss", repoId: REPO_ID, reason: "duplicate submission" },
    });
    for (const reason of [undefined, "", "   "]) {
      const parsed = parseAdminReviewAction(
        { action: "dismiss", repoId: REPO_ID, ...(reason !== undefined ? { reason } : {}) },
        NOW,
      );
      expect(parsed.ok).toBe(false);
      if (!parsed.ok) expect(parsed.fields).toContain("reason");
    }
  });

  it("validates deferUntil as a future offset datetime and canonicalizes to UTC ISO", () => {
    expect(
      parseAdminReviewAction(
        {
          action: "defer",
          repoId: REPO_ID,
          reason: "Wait for maintainer activity labels",
          deferUntil: "2026-12-21T12:00:00+02:00",
        },
        NOW,
      ),
    ).toEqual({
      ok: true,
      action: {
        action: "defer",
        repoId: REPO_ID,
        reason: "Wait for maintainer activity labels",
        deferUntil: "2026-12-21T10:00:00.000Z",
      },
    });
    expect(
      parseAdminReviewAction(
        {
          action: "defer",
          repoId: REPO_ID,
          reason: "later",
          deferUntil: "2026-12-19T12:00:00.001Z",
        },
        NOW,
      ).ok,
    ).toBe(true);

    for (const deferUntil of [
      undefined,
      "not-a-date",
      "2026-12-19T12:00:00.000Z", // equal to now is not future
      "2026-12-18T12:00:00.000Z",
      "2026-12-21", // date only lacks time/offset
    ]) {
      const parsed = parseAdminReviewAction(
        {
          action: "defer",
          repoId: REPO_ID,
          reason: "later",
          ...(deferUntil !== undefined ? { deferUntil } : {}),
        },
        NOW,
      );
      expect(parsed.ok).toBe(false);
      if (!parsed.ok) expect(parsed.fields).toContain("deferUntil");
    }
  });

  it("validates override decisions and requires a reason", () => {
    expect(
      parseAdminReviewAction(
        {
          action: "override",
          repoId: REPO_ID,
          decision: "approved",
          reason: "  curator confirmed project is active  ",
        },
        NOW,
      ),
    ).toEqual({
      ok: true,
      action: {
        action: "override",
        repoId: REPO_ID,
        decision: "approved",
        reason: "curator confirmed project is active",
      },
    });
    for (const decision of ["dismissed", "approved"]) {
      expect(
        parseAdminReviewAction(
          { action: "override", repoId: REPO_ID, decision, reason: "   " },
          NOW,
        ),
      ).toMatchObject({ ok: false });
    }
    const badDecision = parseAdminReviewAction(
      {
        action: "override",
        repoId: REPO_ID,
        decision: "pending",
        reason: "nope",
      },
      NOW,
    );
    expect(badDecision.ok).toBe(false);
    if (!badDecision.ok) expect(badDecision.fields).toContain("decision");
  });

  it("rejects unknown actions, extra keys, bad UUIDs and non-object bodies", () => {
    expect(parseAdminReviewAction({ action: "delete", repoId: REPO_ID }, NOW).ok).toBe(false);
    expect(parseAdminReviewAction({ action: "approve", repoId: "not-a-uuid" }, NOW)).toMatchObject({
      ok: false,
      fields: ["repoId"],
    });
    expect(
      parseAdminReviewAction({ action: "approve", repoId: REPO_ID, actorId: ACTOR_ID }, NOW),
    ).toEqual({ ok: false, fields: ["(root)"] });
    expect(parseAdminReviewAction(null, NOW)).toEqual({ ok: false, fields: ["(root)"] });
    expect(parseAdminReviewAction([], NOW)).toEqual({ ok: false, fields: ["(root)"] });
  });
});

describe("executeAdminReviewAction", () => {
  const base = {
    db: {} as never,
    actorId: ACTOR_ID,
    now: NOW,
  };

  it("maps approve results to HTTP statuses", async () => {
    const approvedRepo = repo({ reviewState: "approved", status: "listed" });
    mocks.approveRepo.mockResolvedValue({
      kind: "approved",
      repo: approvedRepo,
      outboxQueued: true,
    });
    expect(
      await executeAdminReviewAction({
        ...base,
        action: { action: "approve", repoId: REPO_ID, reason: "good first project" },
      }),
    ).toEqual({
      status: 200,
      body: { ok: true, kind: "approved", repo: approvedRepo, outboxQueued: true },
    });
    expect(mocks.approveRepo).toHaveBeenCalledWith(base.db, {
      repoId: REPO_ID,
      actorId: ACTOR_ID,
      now: NOW,
      reason: "good first project",
    });

    mocks.approveRepo.mockResolvedValue({ kind: "already", repo: approvedRepo });
    expect(
      await executeAdminReviewAction({
        ...base,
        action: { action: "approve", repoId: REPO_ID },
      }),
    ).toEqual({ status: 200, body: { ok: true, kind: "already", repo: approvedRepo } });

    mocks.approveRepo.mockResolvedValue({ kind: "not_found" });
    expect(
      await executeAdminReviewAction({
        ...base,
        action: { action: "approve", repoId: REPO_ID },
      }),
    ).toMatchObject({ status: 404, body: { ok: false, error: "not_found" } });

    mocks.approveRepo.mockResolvedValue({ kind: "actor_not_found" });
    expect(
      await executeAdminReviewAction({
        ...base,
        action: { action: "approve", repoId: REPO_ID },
      }),
    ).toMatchObject({ status: 401, body: { ok: false, error: "unauthenticated" } });

    mocks.approveRepo.mockResolvedValue({ kind: "actor_forbidden" });
    expect(
      await executeAdminReviewAction({
        ...base,
        action: { action: "approve", repoId: REPO_ID },
      }),
    ).toMatchObject({ status: 403, body: { ok: false, error: "forbidden" } });

    mocks.approveRepo.mockResolvedValue({
      kind: "dismissed_requires_override",
      repo: approvedRepo,
    });
    expect(
      await executeAdminReviewAction({
        ...base,
        action: { action: "approve", repoId: REPO_ID },
      }),
    ).toMatchObject({ status: 409, body: { ok: false, error: "dismissed_requires_override" } });

    mocks.approveRepo.mockResolvedValue({ kind: "removed", repo: approvedRepo });
    expect(
      await executeAdminReviewAction({
        ...base,
        action: { action: "approve", repoId: REPO_ID },
      }),
    ).toMatchObject({ status: 409, body: { ok: false, error: "removed" } });
  });

  it("maps dismiss results and passes the required reason", async () => {
    const dismissedRepo = repo({ reviewState: "dismissed", status: "hidden" });
    mocks.dismissRepo.mockResolvedValue({ kind: "dismissed", repo: dismissedRepo });
    expect(
      await executeAdminReviewAction({
        ...base,
        action: { action: "dismiss", repoId: REPO_ID, reason: "archived" },
      }),
    ).toEqual({ status: 200, body: { ok: true, kind: "dismissed", repo: dismissedRepo } });
    expect(mocks.dismissRepo).toHaveBeenCalledWith(base.db, {
      repoId: REPO_ID,
      actorId: ACTOR_ID,
      reason: "archived",
      now: NOW,
    });

    mocks.dismissRepo.mockResolvedValue({ kind: "already", repo: dismissedRepo });
    expect(
      await executeAdminReviewAction({
        ...base,
        action: { action: "dismiss", repoId: REPO_ID, reason: "archived" },
      }),
    ).toMatchObject({ status: 200, body: { ok: true, kind: "already" } });
    mocks.dismissRepo.mockResolvedValue({ kind: "actor_forbidden" });
    expect(
      await executeAdminReviewAction({
        ...base,
        action: { action: "dismiss", repoId: REPO_ID, reason: "archived" },
      }),
    ).toMatchObject({ status: 403, body: { ok: false, error: "forbidden" } });
    mocks.dismissRepo.mockResolvedValue({ kind: "not_found" });
    expect(
      await executeAdminReviewAction({
        ...base,
        action: { action: "dismiss", repoId: REPO_ID, reason: "archived" },
      }),
    ).toMatchObject({ status: 404, body: { ok: false, error: "not_found" } });
  });

  it("maps defer results, parses the ISO date and surfaces conflicts", async () => {
    const deferredRepo = repo({ reviewState: "pending", status: "hidden" });
    mocks.deferRepo.mockResolvedValue({ kind: "deferred", repo: deferredRepo });
    expect(
      await executeAdminReviewAction({
        ...base,
        action: {
          action: "defer",
          repoId: REPO_ID,
          reason: "waiting on labels",
          deferUntil: "2026-12-21T10:00:00.000Z",
        },
      }),
    ).toEqual({ status: 200, body: { ok: true, kind: "deferred", repo: deferredRepo } });
    expect(mocks.deferRepo).toHaveBeenCalledWith(base.db, {
      repoId: REPO_ID,
      actorId: ACTOR_ID,
      reason: "waiting on labels",
      deferUntil: new Date("2026-12-21T10:00:00.000Z"),
      now: NOW,
    });

    mocks.deferRepo.mockResolvedValue({ kind: "already", repo: deferredRepo });
    expect(
      await executeAdminReviewAction({
        ...base,
        action: {
          action: "defer",
          repoId: REPO_ID,
          reason: "waiting on labels",
          deferUntil: "2026-12-21T10:00:00.000Z",
        },
      }),
    ).toMatchObject({ status: 200, body: { ok: true, kind: "already" } });

    mocks.deferRepo.mockResolvedValue({
      kind: "conflict",
      reason: "approved repositories are not in the pending queue",
      repo: deferredRepo,
    });
    expect(
      await executeAdminReviewAction({
        ...base,
        action: {
          action: "defer",
          repoId: REPO_ID,
          reason: "waiting on labels",
          deferUntil: "2026-12-21T10:00:00.000Z",
        },
      }),
    ).toEqual({
      status: 409,
      body: {
        ok: false,
        error: "conflict",
        message: "approved repositories are not in the pending queue",
      },
    });
  });

  it("maps override results including outboxQueued true/false and removed", async () => {
    const overridden = repo({ reviewState: "approved", status: "listed" });
    mocks.overrideRepo.mockResolvedValue({
      kind: "overridden",
      repo: overridden,
      outboxQueued: true,
    });
    expect(
      await executeAdminReviewAction({
        ...base,
        action: {
          action: "override",
          repoId: REPO_ID,
          decision: "approved",
          reason: "appeal accepted",
        },
      }),
    ).toEqual({
      status: 200,
      body: { ok: true, kind: "overridden", repo: overridden, outboxQueued: true },
    });
    expect(mocks.overrideRepo).toHaveBeenCalledWith(base.db, {
      repoId: REPO_ID,
      actorId: ACTOR_ID,
      decision: "approved",
      reason: "appeal accepted",
      now: NOW,
    });

    mocks.overrideRepo.mockResolvedValue({
      kind: "overridden",
      repo: repo({ reviewState: "dismissed", status: "hidden" }),
      outboxQueued: false,
    });
    expect(
      await executeAdminReviewAction({
        ...base,
        action: {
          action: "override",
          repoId: REPO_ID,
          decision: "dismissed",
          reason: "policy violation",
        },
      }),
    ).toMatchObject({
      status: 200,
      body: { ok: true, kind: "overridden", outboxQueued: false },
    });

    mocks.overrideRepo.mockResolvedValue({ kind: "already", repo: overridden });
    expect(
      await executeAdminReviewAction({
        ...base,
        action: {
          action: "override",
          repoId: REPO_ID,
          decision: "approved",
          reason: "appeal accepted",
        },
      }),
    ).toMatchObject({ status: 200, body: { ok: true, kind: "already" } });

    mocks.overrideRepo.mockResolvedValue({ kind: "removed", repo: overridden });
    expect(
      await executeAdminReviewAction({
        ...base,
        action: {
          action: "override",
          repoId: REPO_ID,
          decision: "approved",
          reason: "appeal accepted",
        },
      }),
    ).toMatchObject({ status: 409, body: { ok: false, error: "removed" } });

    mocks.overrideRepo.mockResolvedValue({ kind: "actor_not_found" });
    expect(
      await executeAdminReviewAction({
        ...base,
        action: {
          action: "override",
          repoId: REPO_ID,
          decision: "approved",
          reason: "appeal accepted",
        },
      }),
    ).toMatchObject({ status: 401, body: { ok: false, error: "unauthenticated" } });
  });
});
