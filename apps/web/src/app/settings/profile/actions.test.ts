import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getClaimActor: vi.fn(),
  getDb: vi.fn(() => ({ db: {} })),
  updateProfileSettings: vi.fn(),
  getProfileSettings: vi.fn(),
  redirect: vi.fn((url: string) => {
    throw new Error(`NEXT_REDIRECT:${url}`);
  }),
}));

vi.mock("next/navigation", () => ({ redirect: mocks.redirect }));
vi.mock("@/lib/claim-auth", () => ({ getClaimActor: mocks.getClaimActor }));
vi.mock("@/lib/db", () => ({ getDb: mocks.getDb }));
vi.mock("@osquest/db", () => ({
  updateProfileSettings: mocks.updateProfileSettings,
  getProfileSettings: mocks.getProfileSettings,
}));

import { updateProfileSettingsAction } from "./actions";

const USER_ID = "11111111-1111-4111-8111-111111111111";

function buildFormData(fields: {
  profilePublic?: boolean;
  emailNotifications?: boolean;
  frameKey?: string;
  badgeKeys?: string[];
}): FormData {
  const form = new FormData();
  if (fields.profilePublic) form.set("profilePublic", "on");
  if (fields.emailNotifications) form.set("emailNotifications", "on");
  if (fields.frameKey !== undefined) form.set("frameKey", fields.frameKey);
  for (const badge of fields.badgeKeys ?? []) form.append("badgeKeys", badge);
  return form;
}

async function runAction(form: FormData): Promise<string> {
  try {
    await updateProfileSettingsAction(form);
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("NEXT_REDIRECT:")) {
      return error.message.slice("NEXT_REDIRECT:".length);
    }
    throw error;
  }
  throw new Error("expected redirect");
}

beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockReset();
  mocks.getDb.mockReturnValue({ db: {} });
  mocks.redirect.mockImplementation((url: string) => {
    throw new Error(`NEXT_REDIRECT:${url}`);
  });
  mocks.getClaimActor.mockResolvedValue({
    kind: "authenticated",
    actor: { id: USER_ID, login: "octocat", githubId: "583231" },
  });
  mocks.updateProfileSettings.mockResolvedValue({
    kind: "ok",
    settings: {
      profilePublic: true,
      emailNotifications: false,
      ownedDecorations: [],
      equippedFrameKey: null,
      equippedBadgeKeys: [],
    },
  });
});

describe("updateProfileSettingsAction", () => {
  it("redirects signed-out requests to login with a fixed callback", async () => {
    mocks.getClaimActor.mockResolvedValue({ kind: "unauthenticated" });
    const url = await runAction(buildFormData({}));
    expect(url).toBe("/login?callbackUrl=%2Fsettings%2Fprofile");
    expect(mocks.updateProfileSettings).not.toHaveBeenCalled();
  });

  it("returns the banned error redirect without touching the database", async () => {
    mocks.getClaimActor.mockResolvedValue({ kind: "banned" });
    const url = await runAction(buildFormData({}));
    expect(url).toBe("/settings/profile?error=banned");
    expect(mocks.updateProfileSettings).not.toHaveBeenCalled();
  });

  it("rejects more than three badges before the database call", async () => {
    const url = await runAction(buildFormData({ badgeKeys: ["a", "b", "c", "d"] }));
    expect(url).toBe("/settings/profile?error=too_many_badges");
    expect(mocks.updateProfileSettings).not.toHaveBeenCalled();
  });

  it("parses checkboxes (absence is false), empty frame as null and ordered badges", async () => {
    const url = await runAction(
      buildFormData({
        profilePublic: false,
        emailNotifications: true,
        frameKey: "",
        badgeKeys: ["badge-five-merges", "badge-first-merge"],
      }),
    );
    expect(url).toBe("/settings/profile?saved=1");
    expect(mocks.updateProfileSettings).toHaveBeenCalledWith(expect.anything(), {
      userId: USER_ID,
      profilePublic: false,
      emailNotifications: true,
      frameKey: null,
      badgeKeys: ["badge-five-merges", "badge-first-merge"],
    });
  });

  it("maps unowned decoration keys to the not_owned error code", async () => {
    mocks.updateProfileSettings.mockResolvedValue({
      kind: "not_owned",
      keys: ["frame-legend"],
    });
    const url = await runAction(buildFormData({ frameKey: "frame-legend", profilePublic: true }));
    expect(url).toBe("/settings/profile?error=not_owned");
  });

  it("maps a missing account to not_found", async () => {
    mocks.updateProfileSettings.mockResolvedValue({ kind: "not_found" });
    mocks.getProfileSettings.mockResolvedValue({ kind: "not_found" });
    const url = await runAction(buildFormData({ profilePublic: true }));
    expect(url).toBe("/settings/profile?error=not_found");
    expect(mocks.getProfileSettings).toHaveBeenCalledWith(expect.anything(), {
      userId: USER_ID,
    });
  });
});
