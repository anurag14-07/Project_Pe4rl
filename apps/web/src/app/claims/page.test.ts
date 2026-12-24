import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  permanentRedirect: vi.fn(),
}));

vi.mock("next/navigation", () => ({ permanentRedirect: mocks.permanentRedirect }));

import ClaimsRedirectPage from "./page";

beforeEach(() => {
  mocks.permanentRedirect.mockReset();
});

describe("/claims redirect", () => {
  it("permanently redirects to the Dashboard claims tracker", async () => {
    await ClaimsRedirectPage({ searchParams: Promise.resolve({}) });
    expect(mocks.permanentRedirect).toHaveBeenCalledWith("/dashboard");
  });

  it("preserves recognized status, cursor and claim_error params while dropping unknown params", async () => {
    await ClaimsRedirectPage({
      searchParams: Promise.resolve({
        status: "merged",
        cursor: "abc",
        claim_error: "limit_reached",
        unknown: "x",
      }),
    });
    expect(mocks.permanentRedirect).toHaveBeenCalledWith(
      "/dashboard?status=merged&cursor=abc&claim_error=limit_reached",
    );
  });

  it("drops invalid params and uses the first value of repeated params", async () => {
    await ClaimsRedirectPage({
      searchParams: Promise.resolve({
        status: ["active", "merged"],
        cursor: ["next", "ignored"],
        claim_error: "x".repeat(65),
      }),
    });
    expect(mocks.permanentRedirect).toHaveBeenCalledWith("/dashboard?status=active&cursor=next");

    mocks.permanentRedirect.mockClear();
    await ClaimsRedirectPage({
      searchParams: Promise.resolve({ status: "bogus", cursor: "   ", claim_error: "banned" }),
    });
    expect(mocks.permanentRedirect).toHaveBeenCalledWith("/dashboard?claim_error=banned");
  });
});
