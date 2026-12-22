import { createElement, type ReactNode } from "react";
import { renderToString } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getAdminActor: vi.fn(),
  getDb: vi.fn(() => ({})),
  listAdminMessages: vi.fn(),
  signInWithGitHub: vi.fn(async () => undefined),
  signOutOfOsQuest: vi.fn(async () => undefined),
}));

vi.mock("next/link", () => ({
  default: (props: { href: string; children?: ReactNode; [key: string]: unknown }) => {
    const { href, children, ...rest } = props;
    return createElement("a", { href, ...rest }, children);
  },
}));
vi.mock("@/lib/admin-auth", () => ({ getAdminActor: mocks.getAdminActor }));
vi.mock("@/lib/db", () => ({ getDb: mocks.getDb }));
vi.mock("@osquest/db", () => ({ listAdminMessages: mocks.listAdminMessages }));
vi.mock("@/app/login/actions", () => ({
  signInWithGitHub: mocks.signInWithGitHub,
  signOutOfOsQuest: mocks.signOutOfOsQuest,
}));
vi.mock("@/components/AdminMessagesForm", () => ({
  AdminMessagesForm: ({ initialTargetLogin }: { initialTargetLogin?: string }) =>
    createElement("form", {
      "data-testid": "admin-messages-form",
      "data-target": initialTargetLogin ?? "",
    }),
}));

import AdminMessagesPage from "./page";

const ADMIN = {
  kind: "admin" as const,
  actor: { id: "22222222-2222-4222-8222-222222222222", githubId: "1", login: "curator" },
};
const NOW = new Date("2026-12-21T12:00:00.000Z");

async function renderPage(searchParams: Record<string, string | string[]> = {}): Promise<string> {
  return renderToString(
    await AdminMessagesPage({ searchParams: Promise.resolve(searchParams) }),
  ).replace(/<!-- -->/g, "");
}

beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockReset();
  mocks.getDb.mockReturnValue({});
  mocks.signInWithGitHub.mockResolvedValue(undefined);
  mocks.signOutOfOsQuest.mockResolvedValue(undefined);
  mocks.listAdminMessages.mockResolvedValue([]);
});

describe("AdminMessagesPage", () => {
  it("gates signed-out visitors with a sign-in form that returns to the page", async () => {
    mocks.getAdminActor.mockResolvedValue({ kind: "unauthenticated" });
    const html = await renderPage();
    expect(html).toContain("Sign in with GitHub");
    expect(html).toContain('value="/admin/messages"');
    expect(mocks.listAdminMessages).not.toHaveBeenCalled();
  });

  it("denies non-admins without querying messages", async () => {
    mocks.getAdminActor.mockResolvedValue({ kind: "forbidden" });
    const html = await renderPage();
    expect(html).toContain("Admin messages are limited");
    expect(html).toContain("Sign out");
    expect(mocks.listAdminMessages).not.toHaveBeenCalled();
  });

  it("renders the composer, Messages nav item and empty history for an admin", async () => {
    mocks.getAdminActor.mockResolvedValue(ADMIN);
    const html = await renderPage();
    expect(mocks.listAdminMessages).toHaveBeenCalledWith(expect.anything(), { limit: 20 });
    expect(html).toContain("Signed in as curator");
    expect(html).toContain("admin-messages-form");
    expect(html).toContain('href="/admin/messages"');
    expect(html).toContain('aria-current="page"');
    expect(html).toContain('href="/admin/submissions"');
    expect(html).toContain("Recommendations");
    expect(html).toContain("header notification inbox");
    expect(html).toContain("No admin messages have been sent yet.");
  });

  it("lists recent broadcasts and direct messages newest first", async () => {
    mocks.getAdminActor.mockResolvedValue(ADMIN);
    mocks.listAdminMessages.mockResolvedValue([
      {
        id: "11111111-1111-4111-8111-111111111111",
        audience: "all",
        body: "Welcome to the new MUGEN season.",
        senderLogin: "curator",
        targetLogin: null,
        createdAt: NOW,
      },
      {
        id: "33333333-3333-4333-8333-333333333333",
        audience: "user",
        body: "Thanks for the great issue ratings.",
        senderLogin: "curator",
        targetLogin: "octocat",
        createdAt: new Date("2026-12-20T12:00:00.000Z"),
      },
    ]);
    const html = await renderPage();
    expect(html).toContain("Everyone on MUGEN");
    expect(html).toContain("@octocat");
    expect(html).toContain("Welcome to the new MUGEN season.");
    expect(html).toContain("Thanks for the great issue ratings.");
    expect(html).toContain("broadcast");
    expect(html).toContain("direct message");
    expect(html).toContain("Sent by curator");
    expect(html).toContain("Dec 21, 2026");
  });

  it("pre-fills a valid member target from the directory and ignores invalid ones", async () => {
    mocks.getAdminActor.mockResolvedValue(ADMIN);

    const valid = await renderPage({ target: " octocat " });
    expect(valid).toContain('data-target="octocat"');
    expect(valid).toContain("Pre-filled as a direct message to @octocat");

    const invalid = await renderPage({ target: "not a login!" });
    expect(invalid).toContain('data-target=""');
    expect(invalid).not.toContain("Pre-filled as a direct message");
  });
});
