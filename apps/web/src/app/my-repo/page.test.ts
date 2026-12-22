import { createElement, type ReactNode } from "react";
import { renderToString } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getClaimActor: vi.fn(),
  signInWithGitHub: vi.fn(async () => undefined),
  signOutOfOsQuest: vi.fn(async () => undefined),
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
vi.mock("@/components/SubmissionForm", () => ({
  SubmissionForm: ({ submitterLogin }: { submitterLogin: string }) =>
    createElement(
      "form",
      { "data-testid": "submission-form", "data-login": submitterLogin },
      "Submission form",
    ),
}));

import MyRepoPage from "./page";

async function renderPage(): Promise<string> {
  return renderToString(await MyRepoPage()).replace(/<!-- -->/g, "");
}

beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockReset();
  mocks.signInWithGitHub.mockResolvedValue(undefined);
  mocks.signOutOfOsQuest.mockResolvedValue(undefined);
});

describe("MyRepoPage", () => {
  it("gates signed-out visitors with a sign-in form that returns to My repo", async () => {
    mocks.getClaimActor.mockResolvedValue({ kind: "unauthenticated" });
    const html = await renderPage();
    expect(html).toContain("Sign in with GitHub");
    expect(html).toContain('value="/my-repo"');
    expect(html).not.toContain("submission-form");
  });

  it("shows a banned gate with a sign-out action", async () => {
    mocks.getClaimActor.mockResolvedValue({ kind: "banned" });
    const html = await renderPage();
    expect(html).toContain("Submissions are unavailable for this account.");
    expect(html).toContain("Sign out");
    expect(html).not.toContain("submission-form");
  });

  it("renders the two-column guide and form with the signed-in login", async () => {
    mocks.getClaimActor.mockResolvedValue({
      kind: "authenticated",
      actor: { id: "11111111-1111-4111-8111-111111111111", login: "octocat", githubId: "1" },
    });
    const html = await renderPage();
    expect(html).toContain("<h1>Share your own project</h1>");
    expect(html).toContain("How to share your own project");
    expect(html).toContain("How MUGEN can help your project");
    expect(html).toContain("MUGEN inbox");
    expect(html).toContain("EXP rewards");
    expect(html).toContain("Signed in as octocat");
    expect(html).toContain('data-login="octocat"');
    expect(html).toContain('href="/my/submissions"');
  });
});
