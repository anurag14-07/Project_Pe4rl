import { describe, expect, it } from "vitest";
import {
  claimErrorMessage,
  claimErrorRedirect,
  isAllowedGitHubIssueUrl,
  isAllowedGitHubPullRequestUrl,
  loginRedirectForIssue,
  mapAbandonClaimResult,
  mapStartClaimResult,
  parseClaimErrorCode,
  parseClaimIssueBody,
  parseIssueIdParam,
  rateLimitedJsonResponse,
  rateLimitedPageResponse,
} from "./claims";

const ISSUE_ID = "11111111-1111-4111-8111-111111111111";
const CLAIM_ID = "22222222-2222-4222-8222-222222222222";
const USER_ID = "33333333-3333-4333-8333-333333333333";
const ISSUE_URL = "https://github.com/octocat/hello-world/issues/42";

function claim(overrides: Record<string, unknown> = {}) {
  return {
    id: CLAIM_ID,
    userId: USER_ID,
    issueId: ISSUE_ID,
    status: "active",
    statusReason: null,
    ratingAtClaim: 72,
    pointsAtClaim: 120,
    difficultyAtClaim: null,
    claimedAt: new Date("2026-12-19T12:00:00Z"),
    resolvedPrNodeId: null,
    resolvedPrUrl: null,
    resolvedPrNumber: null,
    ...overrides,
  } as never;
}

describe("parseClaimIssueBody", () => {
  it("accepts a strict object with a UUID issueId", () => {
    expect(parseClaimIssueBody({ issueId: ISSUE_ID })).toEqual({ ok: true, issueId: ISSUE_ID });
  });

  it("rejects missing, malformed, extra and non-object inputs", () => {
    expect(parseClaimIssueBody({})).toEqual({ ok: false, fields: ["issueId"] });
    expect(parseClaimIssueBody({ issueId: "not-a-uuid" })).toEqual({
      ok: false,
      fields: ["issueId"],
    });
    expect(parseClaimIssueBody({ issueId: ISSUE_ID, userId: USER_ID })).toEqual({
      ok: false,
      fields: ["(root)"],
    });
    expect(parseClaimIssueBody(null)).toEqual({ ok: false, fields: ["(root)"] });
    expect(parseClaimIssueBody("issue")).toEqual({ ok: false, fields: ["(root)"] });
  });
});

describe("parseIssueIdParam", () => {
  it("returns valid UUIDs and null for anything else", () => {
    expect(parseIssueIdParam(ISSUE_ID)).toBe(ISSUE_ID);
    expect(parseIssueIdParam("nope")).toBeNull();
    expect(parseIssueIdParam(null)).toBeNull();
  });
});

describe("GitHub URL allowlists", () => {
  it("accepts canonical issue and pull request URLs", () => {
    expect(isAllowedGitHubIssueUrl(ISSUE_URL)).toBe(true);
    expect(isAllowedGitHubIssueUrl("https://github.com/a-b/c.d_e/issues/1")).toBe(true);
    expect(isAllowedGitHubPullRequestUrl("https://github.com/a/b/pull/7")).toBe(true);
  });

  it("rejects other hosts, schemes, paths and credential tricks", () => {
    const rejectedIssues = [
      "http://github.com/octocat/hello-world/issues/42",
      "https://github.com.evil.example/octocat/hello-world/issues/42",
      "https://evil.example/octocat/hello-world/issues/42",
      "https://github.com:8443/octocat/hello-world/issues/42",
      "https://user@github.com/octocat/hello-world/issues/42",
      "https://github.com/octocat/hello-world/pull/42",
      "https://github.com/octocat/hello-world/issues/0",
      "https://github.com/octocat/hello-world/issues/42/files",
      "javascript:alert(1)",
      "/octocat/hello-world/issues/42",
      "not a url",
    ];
    for (const url of rejectedIssues) {
      expect(isAllowedGitHubIssueUrl(url), url).toBe(false);
    }
    expect(isAllowedGitHubPullRequestUrl(ISSUE_URL)).toBe(false);
    expect(isAllowedGitHubPullRequestUrl("https://github.com/a/b/pull/0")).toBe(false);
  });
});

describe("mapStartClaimResult", () => {
  it("maps created/existing/reactivated to idempotent successes with the GitHub URL", () => {
    for (const kind of ["created", "existing", "reactivated"] as const) {
      const outcome = mapStartClaimResult({ kind, claim: claim(), url: ISSUE_URL });
      expect(outcome.status).toBe(kind === "created" ? 201 : 200);
      expect(outcome.body).toEqual({
        ok: true,
        kind,
        issueUrl: ISSUE_URL,
        claimId: CLAIM_ID,
        status: "active",
        ratingAtClaim: 72,
        pointsAtClaim: 120,
      });
    }
  });

  it("maps every failure kind to a typed status and error code", () => {
    expect(mapStartClaimResult({ kind: "user_not_found" })).toMatchObject({
      status: 401,
      body: { ok: false, error: "unauthenticated" },
    });
    expect(mapStartClaimResult({ kind: "banned" })).toMatchObject({
      status: 403,
      body: { ok: false, error: "banned" },
    });
    expect(mapStartClaimResult({ kind: "issue_not_found" })).toMatchObject({
      status: 404,
      body: { ok: false, error: "issue_not_found" },
    });
    expect(mapStartClaimResult({ kind: "closed" })).toMatchObject({
      status: 409,
      body: { ok: false, error: "issue_closed" },
    });
    expect(mapStartClaimResult({ kind: "repo_unlisted", repoStatus: "hidden" })).toMatchObject({
      status: 409,
      body: { ok: false, error: "repo_unlisted" },
    });
    expect(
      mapStartClaimResult({ kind: "rating_in_progress", reasons: ["provisional"] }),
    ).toMatchObject({
      status: 409,
      body: { ok: false, error: "rating_in_progress", reasons: ["provisional"] },
    });
    expect(mapStartClaimResult({ kind: "manual_review", reasons: ["manual"] })).toMatchObject({
      status: 409,
      body: { ok: false, error: "manual_review", reasons: ["manual"] },
    });
    expect(mapStartClaimResult({ kind: "limit_reached", limit: 5 })).toMatchObject({
      status: 409,
      body: { ok: false, error: "limit_reached", limit: 5 },
    });
    expect(mapStartClaimResult({ kind: "duplicate_inactive", status: "merged" })).toMatchObject({
      status: 409,
      body: { ok: false, error: "duplicate_claim", status: "merged" },
    });
  });
});

describe("mapAbandonClaimResult", () => {
  it("maps abandoned/already_abandoned to 200 and failures to typed errors", () => {
    expect(
      mapAbandonClaimResult({ kind: "abandoned", claim: claim({ status: "abandoned" }) }),
    ).toMatchObject({ status: 200, body: { ok: true, kind: "abandoned", status: "abandoned" } });
    expect(mapAbandonClaimResult({ kind: "already_abandoned", claim: claim() })).toMatchObject({
      status: 200,
      body: { ok: true, kind: "already_abandoned" },
    });
    expect(mapAbandonClaimResult({ kind: "user_not_found" })).toMatchObject({
      status: 401,
      body: { ok: false, error: "unauthenticated" },
    });
    expect(mapAbandonClaimResult({ kind: "banned" })).toMatchObject({
      status: 403,
      body: { ok: false, error: "banned" },
    });
    expect(mapAbandonClaimResult({ kind: "not_found" })).toMatchObject({
      status: 404,
      body: { ok: false, error: "claim_not_found" },
    });
    expect(mapAbandonClaimResult({ kind: "conflict", status: "merged" })).toMatchObject({
      status: 409,
      body: { ok: false, error: "claim_conflict", status: "merged" },
    });
  });
});

describe("redirect helpers and error codes", () => {
  it("builds encoded login and error redirects", () => {
    expect(loginRedirectForIssue(ISSUE_ID)).toBe(
      `/login?callbackUrl=${encodeURIComponent(`/api/claims/start?issue=${ISSUE_ID}`)}`,
    );
    expect(claimErrorRedirect("limit_reached")).toBe("/dashboard?claim_error=limit_reached");
  });

  it("only accepts allow-listed claim error codes", () => {
    expect(parseClaimErrorCode("limit_reached")).toBe("limit_reached");
    expect(parseClaimErrorCode("banned")).toBe("banned");
    expect(parseClaimErrorCode("https://evil.example")).toBeNull();
    expect(parseClaimErrorCode(123)).toBeNull();
    expect(claimErrorMessage("rating_in_progress")).toContain("rated");
  });

  it("returns no-store 429 helpers with Retry-After", async () => {
    const json = rateLimitedJsonResponse(12.2);
    expect(json.status).toBe(429);
    expect(json.headers.get("retry-after")).toBe("13");
    expect(json.headers.get("cache-control")).toBe("no-store");
    expect(await json.json()).toMatchObject({ ok: false, error: "rate_limited" });

    const page = rateLimitedPageResponse(1);
    expect(page.status).toBe(429);
    expect(page.headers.get("retry-after")).toBe("1");
    expect(page.headers.get("cache-control")).toBe("no-store");
    expect(await page.text()).toContain("1 second");
  });
});
