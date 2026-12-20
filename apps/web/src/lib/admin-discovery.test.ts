import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  createOrGetDiscoveryRequest: vi.fn(),
  getLatestDiscoveryRequest: vi.fn(),
}));

vi.mock("@osquest/db", () => mocks);

import type { DiscoveryRequestDetail, DiscoveryRequestRecord } from "@osquest/db";
import {
  ADMIN_DISCOVERY_MAX_BODY_BYTES,
  type AdminDiscoveryRequestInput,
  executeAdminDiscoveryRequest,
  loadAdminDiscovery,
  parseAdminDiscoveryAction,
  readDiscoveryJsonBody,
  toAdminDiscoveryRequestSummary,
  toAdminDiscoveryView,
  validateAdminDiscoveryMutation,
} from "./admin-discovery";

const ACTOR_ID = "22222222-2222-4222-8222-222222222222";
const REQUEST_ID = "11111111-1111-4111-8111-111111111111";
const NOW = new Date("2026-12-21T12:00:00.000Z");
const SITE = "https://osquest.example";

function requestRecord(overrides: Partial<DiscoveryRequestRecord> = {}): DiscoveryRequestRecord {
  return {
    id: REQUEST_ID,
    requestedBy: ACTOR_ID,
    status: "queued",
    requestedAt: NOW,
    startedAt: null,
    finishedAt: null,
    resultLimit: 50,
    stats: {},
    errorMessage: null,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

function requestDetail(): DiscoveryRequestDetail {
  return {
    request: requestRecord({
      status: "completed",
      startedAt: new Date("2026-12-21T12:01:00.000Z"),
      finishedAt: new Date("2026-12-21T12:02:00.000Z"),
      stats: { stored: 1, candidatesFound: 4 },
    }),
    items: [
      {
        position: 1,
        createdAt: new Date("2026-12-21T12:02:00.000Z"),
        repo: {
          id: "33333333-3333-4333-8333-333333333333",
          githubId: "900001",
          fullName: "octocat/hello-world",
        } as never,
      },
    ],
  };
}

beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockReset();
});

describe("validateAdminDiscoveryMutation", () => {
  const base: AdminDiscoveryRequestInput = {
    method: "POST",
    requestUrl: `${SITE}/api/admin/discovery`,
    siteUrl: SITE,
    origin: SITE,
    host: "osquest.example",
    secFetchSite: "same-origin",
    contentType: "application/json",
  };

  it("accepts a same-origin JSON POST and rejects other methods/origins", () => {
    expect(validateAdminDiscoveryMutation(base)).toEqual({ ok: true });
    expect(validateAdminDiscoveryMutation({ ...base, method: "GET" })).toEqual({
      ok: false,
      status: 405,
      error: "method_not_allowed",
    });
    expect(validateAdminDiscoveryMutation({ ...base, origin: "https://evil.example" })).toEqual({
      ok: false,
      status: 403,
      error: "invalid_origin",
    });
    expect(validateAdminDiscoveryMutation({ ...base, secFetchSite: "cross-site" })).toEqual({
      ok: false,
      status: 403,
      error: "cross_site_request",
    });
  });
});

describe("readDiscoveryJsonBody", () => {
  it("parses bounded JSON bytes", async () => {
    const ok = new Request(`${SITE}/api/admin/discovery`, {
      method: "POST",
      body: "{}",
    });
    expect(await readDiscoveryJsonBody(ok)).toEqual({ ok: true, value: {} });

    const invalid = new Request(`${SITE}/api/admin/discovery`, {
      method: "POST",
      body: "{broken",
    });
    expect(await readDiscoveryJsonBody(invalid)).toEqual({
      ok: false,
      status: 400,
      error: "invalid_json",
    });

    const huge = new Request(`${SITE}/api/admin/discovery`, {
      method: "POST",
      headers: { "content-length": String(ADMIN_DISCOVERY_MAX_BODY_BYTES + 1) },
      body: "{}",
    });
    expect(await readDiscoveryJsonBody(huge)).toEqual({
      ok: false,
      status: 413,
      error: "payload_too_large",
    });
  });
});

describe("parseAdminDiscoveryAction", () => {
  it("accepts only an empty JSON object", () => {
    expect(parseAdminDiscoveryAction({})).toEqual({ ok: true });
    expect(parseAdminDiscoveryAction({ force: true })).toEqual({
      ok: false,
      fields: ["(root)"],
    });
    expect(parseAdminDiscoveryAction(null)).toEqual({ ok: false, fields: ["(root)"] });
    expect(parseAdminDiscoveryAction([])).toEqual({ ok: false, fields: ["(root)"] });
    expect(parseAdminDiscoveryAction("{}")).toEqual({ ok: false, fields: ["(root)"] });
  });
});

describe("request views", () => {
  it("serializes timestamps to ISO strings and omits the requestedBy actor", () => {
    const summary = toAdminDiscoveryRequestSummary(requestDetail().request);
    expect(summary).toEqual({
      id: REQUEST_ID,
      status: "completed",
      requestedAt: NOW.toISOString(),
      startedAt: "2026-12-21T12:01:00.000Z",
      finishedAt: "2026-12-21T12:02:00.000Z",
      resultLimit: 50,
      stats: { stored: 1, candidatesFound: 4 },
      errorMessage: null,
    });
    expect(summary).not.toHaveProperty("requestedBy");
    expect(JSON.parse(JSON.stringify(summary))).toEqual(summary);
  });

  it("maps nullable timestamps to null", () => {
    const summary = toAdminDiscoveryRequestSummary(
      requestRecord({ status: "failed", startedAt: NOW, finishedAt: NOW, errorMessage: "boom" }),
    );
    expect(summary).toMatchObject({
      status: "failed",
      startedAt: NOW.toISOString(),
      finishedAt: NOW.toISOString(),
      errorMessage: "boom",
    });
  });

  it("builds a view with ordered candidate items", () => {
    const detail = requestDetail();
    expect(toAdminDiscoveryView(detail)).toEqual({
      request: toAdminDiscoveryRequestSummary(detail.request),
      items: detail.items,
    });
  });
});

describe("executeAdminDiscoveryRequest", () => {
  const base = { db: {} as never, actorId: ACTOR_ID, now: NOW };

  it("maps created and existing requests to 200 with a serialized summary", async () => {
    mocks.createOrGetDiscoveryRequest.mockResolvedValue({
      kind: "created",
      request: requestRecord(),
    });
    const created = await executeAdminDiscoveryRequest(base);
    expect(mocks.createOrGetDiscoveryRequest).toHaveBeenCalledWith(base.db, {
      actorId: ACTOR_ID,
      now: NOW,
    });
    expect(created.status).toBe(200);
    expect(created.body).toMatchObject({
      ok: true,
      kind: "created",
      request: { id: REQUEST_ID, status: "queued", startedAt: null, finishedAt: null },
    });

    mocks.createOrGetDiscoveryRequest.mockResolvedValue({
      kind: "existing",
      request: requestRecord({ status: "running", startedAt: NOW }),
    });
    expect(await executeAdminDiscoveryRequest(base)).toMatchObject({
      status: 200,
      body: { ok: true, kind: "existing", request: { status: "running" } },
    });
  });

  it("maps missing and forbidden actors to 401/403", async () => {
    mocks.createOrGetDiscoveryRequest.mockResolvedValueOnce({ kind: "actor_not_found" });
    expect(await executeAdminDiscoveryRequest(base)).toMatchObject({
      status: 401,
      body: { ok: false, error: "unauthenticated" },
    });

    mocks.createOrGetDiscoveryRequest.mockResolvedValueOnce({ kind: "actor_forbidden" });
    expect(await executeAdminDiscoveryRequest(base)).toMatchObject({
      status: 403,
      body: { ok: false, error: "forbidden" },
    });
  });
});

describe("loadAdminDiscovery", () => {
  it("returns null before the first request", async () => {
    mocks.getLatestDiscoveryRequest.mockResolvedValue(null);
    expect(await loadAdminDiscovery({} as never)).toEqual({
      status: 200,
      body: { ok: true, latest: null },
    });
  });

  it("returns the latest view with candidates", async () => {
    const detail = requestDetail();
    mocks.getLatestDiscoveryRequest.mockResolvedValue(detail);
    const outcome = await loadAdminDiscovery({} as never);
    expect(outcome.status).toBe(200);
    expect(outcome.body).toEqual({
      ok: true,
      latest: {
        request: toAdminDiscoveryRequestSummary(detail.request),
        items: detail.items,
      },
    });
  });
});
