import { MAX_EQUIPPED_BADGES } from "@osquest/core";
import { getProfileSettings, type ProfileDecoration } from "@osquest/db";
import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { signInWithGitHub, signOutOfOsQuest } from "@/app/login/actions";
import { getClaimActor } from "@/lib/claim-auth";
import { getDb } from "@/lib/db";
import type { SearchParamsInput } from "@/lib/filters";
import {
  decorationAssetUrl,
  parseProfileSettingsFormSearchParams,
  profileSettingsErrorMessage,
} from "@/lib/gamification";
import { pageTitle } from "@/lib/site";
import { updateProfileSettingsAction } from "./actions";

export const metadata: Metadata = {
  title: pageTitle("Profile settings"),
  robots: { index: false, follow: false },
};

export const dynamic = "force-dynamic";

function SettingsGate({
  title,
  lede,
  notice,
  children,
}: Readonly<{
  title: string;
  lede: string;
  notice?: string;
  children: ReactNode;
}>) {
  return (
    <div className="shell admin-gate">
      <p className="eyebrow">Settings</p>
      <h1>{title}</h1>
      <p className="lede">{lede}</p>
      {notice !== undefined ? <div className="notice">{notice}</div> : null}
      {children}
    </div>
  );
}

function DecorationIcon({ decoration }: Readonly<{ decoration: ProfileDecoration }>) {
  return (
    <>
      {/* biome-ignore lint/performance/noImgElement: Decoration visuals are static SVG assets. */}
      <img
        className="decoration-option-icon"
        src={decorationAssetUrl(decoration.assetRef)}
        alt=""
        width={36}
        height={36}
      />
    </>
  );
}

export default async function ProfileSettingsPage({
  searchParams,
}: Readonly<{ searchParams: Promise<SearchParamsInput> }>) {
  const access = await getClaimActor();

  if (access.kind === "unauthenticated") {
    return (
      <SettingsGate
        title="Profile settings"
        lede="Sign in with GitHub to choose your decorations and control profile privacy."
      >
        <form action={signInWithGitHub}>
          <input type="hidden" name="callbackUrl" value="/settings/profile" />
          <button type="submit" className="btn btn-primary">
            Sign in with GitHub
          </button>
        </form>
      </SettingsGate>
    );
  }

  if (access.kind === "banned") {
    return (
      <SettingsGate
        title="Profile settings"
        lede="Profile settings are unavailable for this account."
        notice="This account cannot edit profile settings. If you believe this is a mistake, contact the site owner."
      >
        <form action={signOutOfOsQuest}>
          <button type="submit" className="btn">
            Sign out
          </button>
        </form>
      </SettingsGate>
    );
  }

  const [settingsResult, rawParams] = await Promise.all([
    getProfileSettings(getDb(), { userId: access.actor.id }),
    searchParams,
  ]);

  if (settingsResult.kind === "not_found") {
    return (
      <SettingsGate
        title="Profile settings"
        lede="We could not find your account."
        notice="Sign in again to refresh your session."
      >
        <form action={signOutOfOsQuest}>
          <button type="submit" className="btn">
            Sign out
          </button>
        </form>
      </SettingsGate>
    );
  }

  const settings = settingsResult.settings;
  const query = parseProfileSettingsFormSearchParams(rawParams);
  const errorMessage = profileSettingsErrorMessage(query.error);
  const frames = settings.ownedDecorations.filter((decoration) => decoration.kind === "frame");
  const badges = settings.ownedDecorations.filter((decoration) => decoration.kind === "badge");
  const equippedBadgeNames = settings.equippedBadgeKeys
    .map((key) => badges.find((badge) => badge.key === key)?.name)
    .filter((name): name is string => name !== undefined);

  return (
    <div className="shell settings-page">
      <header className="page-heading">
        <p className="eyebrow">Settings</p>
        <h1>Profile settings</h1>
        <p className="lede">
          Choose the frame and badges shown on your public profile, and decide who can see it.
        </p>
      </header>

      {query.saved ? (
        <div className="notice notice-success" role="status">
          Profile settings saved.
        </div>
      ) : null}
      {errorMessage !== null ? (
        <div className="notice notice-error" role="alert">
          {errorMessage}
        </div>
      ) : null}

      <section className="settings-preview" aria-label="Current equipment">
        <p>
          <Link href={`/u/${encodeURIComponent(access.actor.login)}`}>
            View @{access.actor.login}
          </Link>{" "}
          · <Link href="/points">Points history</Link> ·{" "}
          <Link href="/settings/account">Account settings</Link>
        </p>
        <p className="settings-equipped-frame">
          {settings.equippedFrameKey !== null
            ? `Equipped frame: ${
                frames.find((frame) => frame.key === settings.equippedFrameKey)?.name ??
                settings.equippedFrameKey
              }`
            : "No frame equipped."}
        </p>
        <p className="settings-equipped-badges">
          {equippedBadgeNames.length > 0
            ? `Equipped badges: ${equippedBadgeNames.join(", ")}`
            : "No badges equipped."}
        </p>
      </section>

      <form action={updateProfileSettingsAction} className="settings-form">
        <section className="settings-section" aria-labelledby="settings-privacy-heading">
          <h2 id="settings-privacy-heading">Privacy and notifications</h2>
          <label className="settings-toggle">
            <input type="checkbox" name="profilePublic" defaultChecked={settings.profilePublic} />
            <span>
              <strong>Public profile</strong>
              <span className="settings-help">
                When off, only you can see your profile at /u/{access.actor.login}. Your leaderboard
                entry stays ranked by points.
              </span>
            </span>
          </label>
          <label className="settings-toggle">
            <input
              type="checkbox"
              name="emailNotifications"
              defaultChecked={settings.emailNotifications}
            />
            <span>
              <strong>Email notifications</strong>
              <span className="settings-help">
                Receive an optional email when you earn points or unlock a decoration. In-app
                notifications stay on either way.
              </span>
            </span>
          </label>
        </section>

        <section className="settings-section" aria-labelledby="settings-frame-heading">
          <h2 id="settings-frame-heading">Equipped frame</h2>
          {frames.length === 0 ? (
            <p className="settings-help">
              No frames unlocked yet. Merge pull requests to earn decorations.
            </p>
          ) : (
            <div className="settings-frame-field">
              <label htmlFor="profile-frame-select">Avatar frame</label>
              <select
                id="profile-frame-select"
                name="frameKey"
                defaultValue={settings.equippedFrameKey ?? ""}
              >
                <option value="">No frame</option>
                {frames.map((frame) => (
                  <option key={frame.key} value={frame.key}>
                    {frame.name} · {frame.rarity}
                  </option>
                ))}
              </select>
            </div>
          )}
        </section>

        <section className="settings-section" aria-labelledby="settings-badges-heading">
          <h2 id="settings-badges-heading">Equipped badges</h2>
          <p className="settings-help">
            Pick up to {MAX_EQUIPPED_BADGES} badges to display on your profile.
          </p>
          {badges.length === 0 ? (
            <p className="settings-help">
              No badges unlocked yet. Merge pull requests to earn decorations.
            </p>
          ) : (
            <fieldset className="settings-badge-fieldset">
              <legend>Choose up to {MAX_EQUIPPED_BADGES} badges</legend>
              {badges.map((badge) => (
                <label key={badge.key} className="decoration-option">
                  <input
                    type="checkbox"
                    name="badgeKeys"
                    value={badge.key}
                    defaultChecked={settings.equippedBadgeKeys.includes(badge.key)}
                  />
                  <DecorationIcon decoration={badge} />
                  <span className="decoration-option-text">
                    <span className="decoration-option-name">{badge.name}</span>
                    <span className="decoration-option-meta">
                      {badge.description} · {badge.rarity}
                    </span>
                  </span>
                </label>
              ))}
            </fieldset>
          )}
        </section>

        <div className="settings-actions">
          <button type="submit" className="btn btn-primary">
            Save profile settings
          </button>
        </div>
      </form>
    </div>
  );
}
