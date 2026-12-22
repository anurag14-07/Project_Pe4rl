import { createElement, type ReactNode } from "react";
import { renderToString } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getClaimActor: vi.fn(),
  signInWithGitHub: vi.fn(async () => undefined),
  signOutOfOsQuest: vi.fn(async () => undefined),
  deleteAccountAction: vi.fn(async () => undefined),
}));

vi.mock("next/link", () => ({
  default: (props: { href: string; children?: ReactNode; [key: string]: unknown }) => {
    const { href, children, ...rest } = props;
    return createElement("a", { href, ...rest }, children);
  },
}));
vi.mock("@/lib/claim-auth", () => ({ getClaimActor: mocks.getClaimActor }));
vi.mock("@/app/login/actions", () => ({
  signInWithGitHub: mocks.signInWithGitHub,
  signOutOfOsQuest: mocks.signOutOfOsQuest,
}));
vi.mock("./actions", () => ({ deleteAccountAction: mocks.deleteAccountAction }));

import AccountSettingsPage from "./page";

const USER_ID = "11111111-1111-4111-8111-111111111111";

async function renderPage(params: Record<string, string> = {}): Promise<string> {
  const element = await AccountSettingsPage({ searchParams: Promise.resolve(params) });
  return renderToString(element).replace(/<!-- -->/g, "");
}

beforeEach(() => {
  for (const mock of Object.values(mocks)) {
    if (typeof mock === "function" && "mockReset" in mock) mock.mockReset();
  }
  mocks.signInWithGitHub.mockResolvedValue(undefined);
  mocks.signOutOfOsQuest.mockResolvedValue(undefined);
  mocks.deleteAccountAction.mockResolvedValue(undefined);
  mocks.getClaimActor.mockResolvedValue({
    kind: "authenticated",
    actor: { id: USER_ID, login: "octocat", githubId: "583231" },
  });
});

describe("AccountSettingsPage", () => {
  it("signs in with a fixed callback when signed out", async () => {
    mocks.getClaimActor.mockResolvedValue({ kind: "unauthenticated" });
    const html = await renderPage();
    expect(html).toContain("Sign in with GitHub");
    expect(html).toContain('name="callbackUrl"');
    expect(html).toContain('value="/settings/account"');
  });

  it("shows a banned gate with sign out and no data controls", async () => {
    mocks.getClaimActor.mockResolvedValue({ kind: "banned" });
    const html = await renderPage();
    expect(html).toContain("Account settings are unavailable for this account.");
    expect(html).toContain("Sign out");
    expect(html).not.toContain("/api/account/export");
    expect(html).not.toContain("Delete account");
  });

  it("renders export and deletion controls for the signed-in owner", async () => {
    const html = await renderPage();
    expect(html).toContain("Account settings");
    expect(html).toContain("@octocat");
    expect(html).toContain('href="/api/account/export"');
    expect(html).toContain("Download JSON export");
    expect(html).toContain("Type DELETE to confirm deletion");
    expect(html).toContain('name="confirm"');
    expect(html).toContain("Delete account");
    expect(html).toContain("append-only");
    expect(html).toContain("EXP ledger events");
    expect(html).toContain('href="/settings/profile"');
    expect(html).toContain('href="/privacy"');
  });

  it("renders only mapped error codes as alerts", async () => {
    const confirm = await renderPage({ error: "confirm" });
    expect(confirm).toContain("Type DELETE to confirm account deletion.");
    expect(confirm).toContain('role="alert"');

    const unknown = await renderPage({ error: "<script>alert(1)</script>" });
    expect(unknown).not.toContain("<script>alert(1)</script>");
    expect(unknown).not.toContain('role="alert"');
  });
});
