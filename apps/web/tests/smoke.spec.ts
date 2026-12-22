import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

test("home renders seeded repos", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: /Trending now/ })).toBeVisible();
  await expect(page.getByText(/seed-repo/)).not.toHaveCount(0);
});

test("catalog operators filter by language via URL", async ({ page }) => {
  await page.goto("/projects?language=TypeScript");
  await expect(page).toHaveURL(/language=TypeScript/);
  const cards = page.locator(".repo-card");
  await expect(cards.first()).toBeVisible();
  await expect(cards.first()).toContainText("TypeScript");
});

test("repo page shows issues and keyboard reaches Work on this", async ({ page }) => {
  // Seeded repo 2 always has open issues; the home page order is deterministic
  // but ties in trending score can surface a repo with no open issues first.
  await page.goto("/repos/seed-org-2/seed-repo-02");
  await expect(page.getByRole("heading", { name: /Maintainers/ })).toBeVisible();
  const workButton = page.getByTestId("work-on").first();
  await expect(workButton).toBeVisible();

  // Keyboard-only: Tab from the top until the button is focused.
  await page.keyboard.press("Tab");
  let focused = false;
  for (let attempt = 0; attempt < 60; attempt += 1) {
    const tagged = await page.evaluate(() => {
      const el = document.activeElement;
      return el?.getAttribute("data-testid") === "work-on";
    });
    if (tagged) {
      focused = true;
      break;
    }
    await page.keyboard.press("Tab");
  }
  expect(focused).toBe(true);
});

test("home switcher toggles REPOS and OVERVIEW and the dock is present", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: /Trending now/ })).toBeVisible();

  await page.getByRole("tab", { name: /OVERVIEW/ }).click();
  await expect(page.getByRole("heading", { name: "How MUGEN works" })).toBeVisible();
  await expect(page.getByRole("heading", { name: /Trending now/ })).toBeHidden();

  await page.getByRole("tab", { name: /REPOS/ }).click();
  await expect(page.getByRole("heading", { name: /Trending now/ })).toBeVisible();

  const dock = page.getByRole("navigation", { name: "Quick navigation" });
  await expect(dock.getByRole("link", { name: /Leaderboard/ })).toBeVisible();
  await expect(page.getByRole("img", { name: /Git Cat/ })).toBeVisible();
});

test("axe reports no critical violations on home and a repo page", async ({ page }) => {
  await page.goto("/");
  const homeResults = await new AxeBuilder({ page }).analyze();
  const homeCritical = homeResults.violations.filter((v) => v.impact === "critical");
  expect(homeCritical).toEqual([]);

  await page.locator(".repo-card h3 a").first().click();
  const repoResults = await new AxeBuilder({ page }).analyze();
  const repoCritical = repoResults.violations.filter((v) => v.impact === "critical");
  expect(repoCritical).toEqual([]);
});
