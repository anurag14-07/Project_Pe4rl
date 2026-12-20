import { createElement, type ReactNode } from "react";
import { renderToString } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getClaimActor: vi.fn(),
  getDb: vi.fn(() => ({})),
  getProfileSettings: vi.fn(),
  signInWithGitHub: vi.fn(async () => undefined),
  signOutOfOsQuest: vi.fn(async () => undefined),
  updateProfileSettingsAction: vi.fn(async () => undefined),
}));

vi.mock("next/link", () => ({
  default: (props: { href: string; children?: ReactNode; [key: string]: unknown }) => {
    const { href, children, ...rest } = props;
    return createElement("a", { href, ...rest }, children);
  },
}));
vi.mock("@/lib/claim-auth", () => ({ getClaimActor: mocks.getClaimActor }));
vi.mock("@/lib/db", () => ({ getDb: mocks.getDb }));
vi.mock("@osquest/db", () => ({ getProfileSettings: mocks.getProfileSettings }));
vi.mock("@/app/login/actions", () => ({
  signInWithGitHub: mocks.signInWithGitHub,
  signOutOfOsQuest: mocks.signOutOfOsQuest,
}));
vi.mock("./actions", () => ({
  updateProfileSettingsAction: mocks.updateProfileSettingsAction,
}));

import ProfileSettingsPage from "./page";

const USER_ID = "11111111-1111-4111-8111-111111111111";
const LOGIN = "octocat";

function decoration(overrides: Record<string, unknown> = {}) {
  return {
    key: "frame-kindled",
    name: "Kindled Frame",
    description: "Earned for a four-week merge streak.",
    rarity: "rare",
    kind: "frame",
    assetRef: "decorations/frame-kindled.svg",
    awardedAt: "2026-12-01T00:00:00.000Z",
    ...overrides,
  };
}

function settings(overrides: Record<string, unknown> = {}) {
  return {
    profilePublic: true,
    emailNotifications: true,
    ownedDecorations: [
      decoration(),
      decoration({
        key: "badge-first-merge",
        name: "First Merge",
        description: "Merged your first issue.",
        rarity: "common",
        kind: "badge",
        assetRef: "decorations/first-merge.svg",
      }),
      decoration({
        key: "badge-five-merges",
        name: "Five Merges",
        description: "Merged five issues.",
        rarity: "common",
        kind: "badge",
        assetRef: "decorations/five-merges.svg",
      }),
      decoration({
        key: "effect-glow",
        name: "Glow Name",
        description: "A shimmering login.",
        rarity: "epic",
        kind: "name_effect",
        assetRef: "decorations/effect-glow.svg",
      }),
    ],
    equippedFrameKey: "frame-kindled",
    equippedBadgeKeys: ["badge-first-merge"],
    ...overrides,
  };
}

function clean(html: string): string {
  return html.replace(/<!-- -->/g, "");
}

async function renderPage(params: Record<string, string> = {}): Promise<string> {
  const element = await ProfileSettingsPage({ searchParams: Promise.resolve(params) });
  return clean(renderToString(element));
}

beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockReset();
  mocks.getDb.mockReturnValue({});
  mocks.signInWithGitHub.mockResolvedValue(undefined);
  mocks.signOutOfOsQuest.mockResolvedValue(undefined);
  mocks.getClaimActor.mockResolvedValue({
    kind: "authenticated",
    actor: { id: USER_ID, login: LOGIN, githubId: "583231" },
  });
  mocks.getProfileSettings.mockResolvedValue({ kind: "ok", settings: settings() });
});

describe("ProfileSettingsPage", () => {
  it("shows a sign-in gate when signed out", async () => {
    mocks.getClaimActor.mockResolvedValue({ kind: "unauthenticated" });
    const html = await renderPage();
    expect(html).toContain("Sign in with GitHub");
    expect(html).toContain('name="callbackUrl"');
    expect(html).toContain('value="/settings/profile"');
    expect(mocks.getProfileSettings).not.toHaveBeenCalled();
  });

  it("shows a banned gate with sign out", async () => {
    mocks.getClaimActor.mockResolvedValue({ kind: "banned" });
    const html = await renderPage();
    expect(html).toContain("Profile settings are unavailable for this account.");
    expect(html).toContain("Sign out");
    expect(mocks.getProfileSettings).not.toHaveBeenCalled();
  });

  it("renders the settings form with owned frames and badge checkboxes", async () => {
    const html = await renderPage();
    expect(mocks.getProfileSettings).toHaveBeenCalledWith(expect.anything(), {
      userId: USER_ID,
    });
    expect(html).toContain("Profile settings");
    expect(html).toContain('name="profilePublic"');
    expect(html).toContain('name="emailNotifications"');
    expect(html).toContain('name="frameKey"');
    expect(html).toContain('<option value="frame-kindled" selected="">Kindled Frame');
    expect(html).toContain('name="badgeKeys"');
    expect(html).toContain('value="badge-first-merge"');
    expect(html).toContain('value="badge-five-merges"');
    // Name effects are not selectable as badges or frames.
    expect(html).not.toContain("effect-glow");
    expect(html).toContain("Equipped frame: Kindled Frame");
    expect(html).toContain("Equipped badges: First Merge");
    expect(html).toContain('href="/u/octocat"');
  });

  it("defaults empty equipment and no owned decorations", async () => {
    mocks.getProfileSettings.mockResolvedValue({
      kind: "ok",
      settings: settings({
        profilePublic: false,
        emailNotifications: false,
        ownedDecorations: [],
        equippedFrameKey: null,
        equippedBadgeKeys: [],
      }),
    });
    const html = await renderPage();
    expect(html).toContain("No frame equipped.");
    expect(html).toContain("No badges equipped.");
    expect(html).toContain("No frames unlocked yet.");
    expect(html).toContain("No badges unlocked yet.");
    expect(html).not.toContain('name="frameKey"');
  });

  it("renders saved and error notices", async () => {
    const saved = await renderPage({ saved: "1" });
    expect(saved).toContain("Profile settings saved.");

    const restricted = await renderPage({ error: "not_owned" });
    expect(restricted).toContain("One of those decorations is not available on this account.");

    const unknown = await renderPage({ error: "???" });
    expect(unknown).toContain("That profile settings update could not be saved.");
  });

  it("shows the not-found fallback with sign out", async () => {
    mocks.getProfileSettings.mockResolvedValue({ kind: "not_found" });
    const html = await renderPage();
    expect(html).toContain("We could not find your account.");
    expect(html).toContain("Sign out");
  });
});
