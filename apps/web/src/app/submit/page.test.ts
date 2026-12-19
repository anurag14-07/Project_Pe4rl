import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getClaimActor: vi.fn(),
  signInWithGitHub: vi.fn(async () => undefined),
  signOutOfOsQuest: vi.fn(async () => undefined),
}));

vi.mock("next/link", () => ({
  default: (props: { href: string; children?: unknown; [key: string]: unknown }) => {
    const { href, children, ...rest } = props;
    return createElement("a", { href, ...rest }, children as never);
  },
}));
vi.mock("@/lib/claim-auth", () => ({ getClaimActor: mocks.getClaimActor }));
vi.mock("@/app/login/actions", () => ({
  signInWithGitHub: mocks.signInWithGitHub,
  signOutOfOsQuest: mocks.signOutOfOsQuest,
}));
vi.mock("@/components/SubmissionForm", () => ({
  SubmissionForm: () => createElement("form", { "data-testid": "submission-form" }),
}));

import SubmitPage from "./page";

beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockReset();
  mocks.signInWithGitHub.mockResolvedValue(undefined);
  mocks.signOutOfOsQuest.mockResolvedValue(undefined);
});

describe("SubmitPage", () => {
  it("shows a sign-in gate with the /submit callback when signed out", async () => {
    mocks.getClaimActor.mockResolvedValue({ kind: "unauthenticated" });
    const html = renderToString(await SubmitPage());
    expect(html).toContain("Sign in with GitHub");
    expect(html).toContain('value="/submit"');
    expect(html).not.toContain("submission-form");
  });

  it("blocks banned accounts from seeing the submission form", async () => {
    mocks.getClaimActor.mockResolvedValue({ kind: "banned" });
    const html = renderToString(await SubmitPage());
    expect(html).toContain("Submissions are unavailable for this account.");
    expect(html).toContain("Sign out");
    expect(html).not.toContain("submission-form");
  });

  it("renders the submission guidelines and form for signed-in users", async () => {
    mocks.getClaimActor.mockResolvedValue({
      kind: "authenticated",
      actor: { id: "11111111-1111-4111-8111-111111111111", login: "octocat", githubId: "1" },
    });
    const html = renderToString(await SubmitPage()).replace(/<!-- -->/g, "");
    expect(html).toContain("Submit a repository");
    expect(html).toContain("Signed in as octocat");
    expect(html).toContain("license file on the default branch");
    expect(html).toContain("A push within the last 12 months");
    expect(html).toContain('href="/my/submissions"');
    expect(html).toContain("submission-form");
  });
});
