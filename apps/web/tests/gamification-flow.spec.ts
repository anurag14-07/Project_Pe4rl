import { expect, type Page, test } from "@playwright/test";

/**
 * Part 09 gamification E2E with mocked GitHub OAuth.
 *
 * `tests/mock-github-fetch.mjs` signs the browser in as seeded `seed-user-02`,
 * who owns the Kindled frame and the First Merge / Five Merges badges. The
 * tests restore any profile settings they change before finishing.
 */

const LOGIN = "seed-user-02";

async function mockGitHubOAuth(page: Page): Promise<void> {
  await page.route(/^https:\/\/github\.com\/login\/oauth\/authorize/, async (route) => {
    const url = new URL(route.request().url());
    const redirectUri = url.searchParams.get("redirect_uri");
    const state = url.searchParams.get("state");
    if (redirectUri === null) {
      await route.abort();
      return;
    }
    const callback = new URL(redirectUri);
    callback.searchParams.set("code", "e2e-mock-code");
    if (state !== null) callback.searchParams.set("state", state);
    await route.fulfill({ status: 302, headers: { location: callback.toString() } });
  });
}

async function signInToSettings(page: Page): Promise<void> {
  await mockGitHubOAuth(page);
  await page.goto("/settings/profile");
  await page.getByRole("button", { name: "Sign in with GitHub" }).click();
  await expect(page).toHaveURL(/\/settings\/profile$/);
  await expect(page.getByRole("heading", { name: "Profile settings", exact: true })).toBeVisible();
  await expect(page.locator('input[name="profilePublic"]')).toBeVisible();
}

/**
 * Restore the seeded baseline (public profile, Kindled frame, First Merge and
 * Five Merges badges) regardless of which page the test failed on. Best effort
 * so a failure in the test body is not masked by cleanup.
 */
async function restoreSeededSettings(page: Page): Promise<void> {
  try {
    if (!page.url().includes("/settings/profile")) {
      await page.goto("/settings/profile");
    }
    const publicToggle = page.locator('input[name="profilePublic"]');
    if ((await publicToggle.count()) === 0) return; // signed out or gated
    await publicToggle.check();
    const frameSelect = page.locator("#profile-frame-select");
    if ((await frameSelect.count()) > 0) {
      await frameSelect.selectOption("frame_kindled");
    }
    for (const badge of ["first_merge", "five_merges"]) {
      const box = page.locator(`input[name="badgeKeys"][value="${badge}"]`);
      if ((await box.count()) > 0) await box.check();
    }
    await page.getByRole("button", { name: "Save profile settings" }).click();
    await page.waitForURL(/\/settings\/profile\?saved=1$/).catch(() => undefined);
  } catch {
    // Cleanup is best effort; the happy path already restored state.
  }
}

test("public profile shows seeded decorations, merged PRs and activity", async ({ page }) => {
  await page.goto(`/u/${LOGIN}`);

  await expect(page.getByRole("heading", { level: 1, name: LOGIN })).toBeVisible();
  await expect(
    page.locator('.profile-avatar-wrap[data-equipped-frame="frame_kindled"]'),
  ).toBeVisible();
  await expect(page.locator(".profile-frame")).toBeVisible();
  await expect(page.locator('[data-decoration="frame_kindled"]')).toContainText("Equipped frame");
  await expect(page.locator('[data-decoration="first_merge"]')).toContainText("Equipped badge");
  await expect(page.locator('[data-decoration="five_merges"]')).toContainText("Equipped badge");
  await expect(page.getByRole("heading", { name: "Merged pull requests" })).toBeVisible();
  await expect(page.locator(".profile-pr-item").first()).toBeVisible();
  await expect(page.getByRole("img", { name: /Merged pull request activity/ })).toBeVisible();
});

test("owner equips a frame and badges, and changes persist across reloads", async ({ page }) => {
  await signInToSettings(page);

  try {
    await page.locator("#profile-frame-select").selectOption("");
    await page.locator('input[name="badgeKeys"][value="five_merges"]').uncheck();
    await page.getByRole("button", { name: "Save profile settings" }).click();

    await expect(page).toHaveURL(/\/settings\/profile\?saved=1$/);
    await expect(page.getByText("Profile settings saved.")).toBeVisible();
    await expect(page.locator(".settings-equipped-frame")).toHaveText("No frame equipped.");
    await expect(page.locator(".settings-equipped-badges")).toHaveText(
      "Equipped badges: First Merge",
    );

    await page.reload();
    await expect(page.locator("#profile-frame-select")).toHaveValue("");
    await expect(page.locator(".settings-equipped-frame")).toHaveText("No frame equipped.");
    await expect(page.locator(".settings-equipped-badges")).toHaveText(
      "Equipped badges: First Merge",
    );

    await page.locator("#profile-frame-select").selectOption("frame_kindled");
    await page.locator('input[name="badgeKeys"][value="five_merges"]').check();
    await page.getByRole("button", { name: "Save profile settings" }).click();
    await expect(page).toHaveURL(/\/settings\/profile\?saved=1$/);
    await expect(page.locator(".settings-equipped-frame")).toHaveText(
      "Equipped frame: Kindled Frame",
    );
    await expect(page.locator(".settings-equipped-badges")).toHaveText(
      "Equipped badges: First Merge, Five Merges",
    );
  } finally {
    await restoreSeededSettings(page);
  }
});

test("privacy toggle keeps the owner view and hides the profile from visitors", async ({
  page,
  browser,
}) => {
  await signInToSettings(page);
  const visitorContext = await browser.newContext();
  const visitor = await visitorContext.newPage();

  try {
    await page.locator('input[name="profilePublic"]').uncheck();
    await page.getByRole("button", { name: "Save profile settings" }).click();
    await expect(page).toHaveURL(/\/settings\/profile\?saved=1$/);

    await page.goto(`/u/${LOGIN}`);
    await expect(
      page.getByText("Your profile is private. Only you can see this page."),
    ).toBeVisible();
    await expect(page.locator('[data-decoration="frame_kindled"]')).toBeVisible();

    await visitor.goto(`/u/${LOGIN}`);
    await expect(visitor.getByText(/This profile is private\./)).toBeVisible();
    await expect(visitor.locator(".decoration-shelf")).toHaveCount(0);
    await expect(visitor.locator(".profile-pr-list")).toHaveCount(0);

    await page.goto("/settings/profile");
    await page.locator('input[name="profilePublic"]').check();
    await page.getByRole("button", { name: "Save profile settings" }).click();
    await expect(page).toHaveURL(/\/settings\/profile\?saved=1$/);

    await visitor.reload();
    await expect(visitor.locator('[data-decoration="frame_kindled"]')).toBeVisible();
    await expect(visitor.getByRole("img", { name: /Merged pull request activity/ })).toBeVisible();
  } finally {
    await visitorContext.close();
    await restoreSeededSettings(page);
  }
});

test("leaderboard and signed-in points history render seeded gamification data", async ({
  page,
}) => {
  await page.goto("/leaderboard");
  await expect(page.getByRole("heading", { level: 1, name: "Leaderboard" })).toBeVisible();
  const table = page.locator(".leaderboard-table").first();
  await expect(table).toBeVisible();
  await expect(page.locator('a[href="/u/seed-user-01"]').first()).toBeVisible();

  await signInToSettings(page);
  await page.goto("/points");
  await expect(page.getByRole("heading", { level: 1, name: "Points history" })).toBeVisible();
  await expect(page.getByText("Monthly per-repository cap:")).toBeVisible();
  await expect(page.locator(".points-history .point-event").first()).toBeVisible();
});
