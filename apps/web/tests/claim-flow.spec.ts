import { expect, type Page, test } from "@playwright/test";

/**
 * Claim flow E2E with mocked GitHub OAuth.
 *
 * `playwright.config.ts` starts Next with `tests/mock-github-fetch.mjs`
 * preloaded, which intercepts the server-side token exchange and userinfo
 * calls. Browser navigations to github.com (authorize + final issue URL) are
 * fulfilled by the route mocks below. Requires a migrated + seeded database
 * with at least one claimable issue; the claim test skips when none exists.
 */

const MOCK_OAUTH_LOGIN = "e2e-claimer";

async function mockGitHubBrowserRoutes(page: Page): Promise<void> {
  await page.route(
    /^https:\/\/github\.com\/(?!login\/oauth\/authorize)[^/]+\/[^/]+\/issues\/\d+$/,
    async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "text/html",
        body: "<!doctype html><html><head><title>GitHub issue (mocked)</title></head><body><p>Mock GitHub issue page</p></body></html>",
      });
    },
  );

  await page.route("https://github.com/login/oauth/authorize**", async (route) => {
    const url = new URL(route.request().url());
    const redirectUri = url.searchParams.get("redirect_uri");
    const state = url.searchParams.get("state");
    if (redirectUri === null || state === null) {
      await route.abort();
      return;
    }
    const callback = new URL(redirectUri);
    callback.searchParams.set("code", "e2e-mock-code");
    callback.searchParams.set("state", state);
    await route.fulfill({ status: 302, headers: { location: callback.toString() } });
  });
}

test("signed-out Work on this goes through login, records the claim, then redirects to GitHub", async ({
  page,
}) => {
  await mockGitHubBrowserRoutes(page);
  await page.goto("/issues");

  const workLink = page.locator('a[data-testid="work-on"]').first();
  if ((await workLink.count()) === 0) {
    test.skip(true, "No claimable issue with points in the seeded database.");
    return;
  }

  const href = await workLink.getAttribute("href");
  expect(href).toMatch(/^\/api\/claims\/start\?issue=[0-9a-f-]{36}$/);
  const issueId = new URL(href as string, "http://127.0.0.1").searchParams.get("issue");
  expect(issueId).not.toBeNull();

  // Signed-out click lands on the login interstitial preserving intent.
  await workLink.click();
  await expect(page).toHaveURL(/\/login\?callbackUrl=/);
  const expectedCallback = `/api/claims/start?issue=${issueId}`;
  await expect(page.locator('input[name="callbackUrl"]')).toHaveValue(expectedCallback);
  await expect(page.getByRole("heading", { name: "Sign in to OSQuest" })).toBeVisible();

  // Continue with GitHub: mocked authorize -> Auth.js callback -> start -> GitHub issue.
  await page.getByRole("button", { name: "Continue with GitHub" }).click();
  await expect(page).toHaveURL(/^https:\/\/github\.com\/[^/]+\/[^/]+\/issues\/\d+$/);
  const finalUrl = new URL(page.url());
  expect(finalUrl.pathname).toMatch(/^\/[^/]+\/[^/]+\/issues\/[1-9][0-9]*$/);

  // The claim was committed before the redirect: it appears on /claims with frozen points.
  await page.goto("/claims");
  await expect(page.getByRole("heading", { name: "My claims", exact: true })).toBeVisible();
  await expect(page.getByText(`Signed in as ${MOCK_OAUTH_LOGIN}`)).toBeVisible();
  const claimCard = page
    .locator(".claim-card")
    .filter({ hasText: finalUrl.pathname.split("/").pop() as string })
    .first();
  await expect(claimCard).toBeVisible();
  await expect(claimCard).toContainText("frozen at claim");
  await expect(claimCard).toContainText("Active");
});

test("open redirect attempts through callbackUrl are rejected", async ({ page }) => {
  const attempts = [
    "https://evil.example/steal",
    "//evil.example/steal",
    "///evil.example/steal",
    "/\\evil.example",
    "/%2f%2fevil.example",
    "javascript:alert(1)",
  ];
  for (const attempt of attempts) {
    await page.goto(`/login?callbackUrl=${encodeURIComponent(attempt)}`);
    await expect(page.locator('input[name="callbackUrl"]')).toHaveValue("/claims");
  }

  await page.goto(`/login?callbackUrl=${encodeURIComponent("/claims?status=active")}`);
  await expect(page.locator('input[name="callbackUrl"]')).toHaveValue("/claims?status=active");
});
