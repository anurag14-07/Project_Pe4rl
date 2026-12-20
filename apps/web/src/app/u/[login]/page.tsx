import { getPublicProfile, type ProfileDecoration, type PublicProfile } from "@osquest/db";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";
import { TierBadge } from "@/components/TierBadge";
import { getClaimActor } from "@/lib/claim-auth";
import { isAllowedGitHubPullRequestUrl } from "@/lib/claims";
import { getDb } from "@/lib/db";
import { formatDate } from "@/lib/format";
import {
  buildActivityHeatmap,
  decorationAssetUrl,
  formatPoints,
  tierForPoints,
} from "@/lib/gamification";
import { pageTitle } from "@/lib/site";

export const dynamic = "force-dynamic";

const loginSchema = z.string().trim().min(1).max(100);

interface ProfilePageProps {
  readonly params: Promise<{ login: string }>;
}

export async function generateMetadata({ params }: ProfilePageProps): Promise<Metadata> {
  const { login: rawLogin } = await params;
  const parsed = loginSchema.safeParse(rawLogin);
  const login = parsed.success ? parsed.data : "Profile";
  return {
    title: pageTitle(`${login} profile`),
    description: `Points, tier, decorations and merged pull requests for ${login} on OSQuest.`,
    robots: { index: false, follow: true },
  };
}

const KIND_LABELS: Readonly<Record<ProfileDecoration["kind"], string>> = {
  frame: "Avatar frame",
  badge: "Badge",
  name_effect: "Name effect",
};

function Avatar({
  login,
  avatarUrl,
  frame,
}: Readonly<{
  login: string;
  avatarUrl: string | null;
  frame: ProfileDecoration | null;
}>) {
  return (
    <div className="profile-avatar-wrap" data-equipped-frame={frame?.key ?? ""}>
      {avatarUrl !== null ? (
        /* biome-ignore lint/performance/noImgElement: GitHub avatar URLs are external and intentionally not optimized. */
        <img
          className="profile-avatar"
          src={avatarUrl}
          alt={`${login} avatar`}
          width={120}
          height={120}
          referrerPolicy="no-referrer"
        />
      ) : (
        <span className="profile-avatar avatar-fallback" aria-hidden="true">
          {login.slice(0, 1).toUpperCase()}
        </span>
      )}
      {frame !== null ? (
        /* biome-ignore lint/performance/noImgElement: Decoration visuals are static SVG assets. */
        <img
          className="profile-frame"
          src={decorationAssetUrl(frame.assetRef)}
          alt=""
          aria-hidden="true"
          width={120}
          height={120}
        />
      ) : null}
    </div>
  );
}

function TierProgressPanel({ totalPoints }: Readonly<{ totalPoints: string }>) {
  const tier = tierForPoints(totalPoints);
  const percent = Math.round(tier.progressRatio * 100);
  return (
    <section className="profile-tier" aria-label="Tier progress">
      <div className="profile-tier-heading">
        <TierBadge tier={tier} />
        <p className="mono">
          {tier.nextName !== null && tier.pointsToNext !== null
            ? `${formatPoints(tier.pointsToNext)} points to ${tier.nextName}`
            : "Top tier reached"}
        </p>
      </div>
      <div
        className="tier-progress-track"
        role="progressbar"
        aria-label="Progress to next tier"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
      >
        <span className="tier-progress-fill" style={{ width: `${percent}%` }} />
      </div>
      <p className="profile-tier-caption">{tier.caption}</p>
    </section>
  );
}

function DecorationShelf({ profile }: Readonly<{ profile: PublicProfile }>) {
  if (profile.decorations.length === 0) {
    return (
      <section className="profile-section" aria-labelledby="profile-decorations-heading">
        <h2 id="profile-decorations-heading">Decorations</h2>
        <p className="empty-state">No decorations unlocked yet.</p>
      </section>
    );
  }
  return (
    <section className="profile-section" aria-labelledby="profile-decorations-heading">
      <h2 id="profile-decorations-heading">Decorations</h2>
      <ul className="decoration-shelf">
        {profile.decorations.map((decoration) => {
          const frameEquipped =
            decoration.kind === "frame" && decoration.key === profile.equippedFrameKey;
          const badgeSlot = profile.equippedBadgeKeys.indexOf(decoration.key);
          const badgeEquipped = decoration.kind === "badge" && badgeSlot !== -1;
          return (
            <li
              key={decoration.key}
              className={`decoration-card rarity-${decoration.rarity}`}
              data-decoration={decoration.key}
            >
              {/* biome-ignore lint/performance/noImgElement: Decoration visuals are static SVG assets. */}
              <img
                className="decoration-icon"
                src={decorationAssetUrl(decoration.assetRef)}
                alt=""
                width={64}
                height={64}
              />
              <div className="decoration-body">
                <h3>{decoration.name}</h3>
                <p className="decoration-meta mono">
                  {KIND_LABELS[decoration.kind]} · {decoration.rarity}
                </p>
                <p>{decoration.description}</p>
                {frameEquipped ? <span className="chip">Equipped frame</span> : null}
                {badgeEquipped ? <span className="chip">Equipped badge</span> : null}
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function MergedPrList({ profile }: Readonly<{ profile: PublicProfile }>) {
  return (
    <section className="profile-section" aria-labelledby="profile-prs-heading">
      <h2 id="profile-prs-heading">Merged pull requests</h2>
      {profile.mergedPrs.length === 0 ? (
        <p className="empty-state">No merged pull requests recorded yet.</p>
      ) : (
        <ul className="profile-pr-list">
          {profile.mergedPrs.map((pr) => {
            const repoLabel = pr.repoFullName ?? "Repository";
            const numberLabel = pr.prNumber !== null ? `#${pr.prNumber}` : "merged PR";
            const label = `${repoLabel} ${numberLabel}`;
            const allowed = isAllowedGitHubPullRequestUrl(pr.prUrl);
            return (
              <li key={pr.eventId} className="profile-pr-item">
                <span className="profile-pr-title">
                  {allowed ? (
                    <a href={pr.prUrl} target="_blank" rel="noopener noreferrer">
                      {label}
                    </a>
                  ) : (
                    label
                  )}
                </span>
                <span className="profile-pr-meta mono">
                  +{formatPoints(pr.points)} pts · {formatDate(pr.awardedAt)}
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

function ActivityHeatmap({ profile, now }: Readonly<{ profile: PublicProfile; now: Date }>) {
  const heatmap = buildActivityHeatmap(profile.activity, now);
  const cellSize = 12;
  const gap = 2;
  const step = cellSize + gap;
  const width = heatmap.weeks.length * step;
  const height = 7 * step;
  return (
    <section className="profile-section" aria-labelledby="profile-activity-heading">
      <h2 id="profile-activity-heading">Activity</h2>
      <p className="profile-activity-summary">
        {formatPoints(heatmap.totalMergedPrs)} merged PR
        {heatmap.totalMergedPrs === 1 ? "" : "s"} in the last 12 months
      </p>
      <div className="heatmap-scroll">
        <svg
          className="activity-heatmap"
          width={width}
          height={height}
          viewBox={`0 0 ${width} ${height}`}
          role="img"
          aria-label={`Merged pull request activity from ${heatmap.startDay} to ${heatmap.endDay}: ${heatmap.totalMergedPrs} merged PRs`}
        >
          <title>Merged PR activity over the last 12 months</title>
          {heatmap.weeks.map((week, weekIndex) =>
            week.cells.map((cell, dayIndex) =>
              cell.inRange ? (
                <rect
                  key={cell.day}
                  className={`heatmap-cell level-${cell.level}`}
                  x={weekIndex * step}
                  y={dayIndex * step}
                  width={cellSize}
                  height={cellSize}
                  rx={2}
                  data-day={cell.day}
                  data-count={cell.count}
                  data-level={cell.level}
                />
              ) : null,
            ),
          )}
        </svg>
      </div>
      <p className="heatmap-caption mono">
        {heatmap.startDay} to {heatmap.endDay} (UTC)
      </p>
    </section>
  );
}

function PrivateProfile({ login }: Readonly<{ login: string }>) {
  return (
    <div className="shell profile-page">
      <p className="eyebrow">Profile</p>
      <h1>{login}</h1>
      <div className="notice" role="status">
        <strong>This profile is private.</strong> This contributor has chosen to hide their points,
        decorations and merged pull requests.
      </div>
      <p>
        <Link href="/leaderboard">Back to leaderboard</Link>
      </p>
    </div>
  );
}

export default async function ProfilePage({ params }: ProfilePageProps) {
  const { login: rawLogin } = await params;
  const parsedLogin = loginSchema.safeParse(rawLogin);
  if (!parsedLogin.success) notFound();
  const login = parsedLogin.data;

  const access = await getClaimActor();
  const viewerUserId = access.kind === "authenticated" ? access.actor.id : undefined;
  const now = new Date();
  const result = await getPublicProfile(getDb(), {
    login,
    ...(viewerUserId !== undefined ? { viewerUserId } : {}),
    now,
  });

  if (result.kind === "not_found") notFound();
  if (result.kind === "private") return <PrivateProfile login={login} />;

  const profile = result.profile;
  const equippedFrame =
    profile.equippedFrameKey !== null
      ? (profile.decorations.find(
          (decoration) =>
            decoration.kind === "frame" && decoration.key === profile.equippedFrameKey,
        ) ?? null)
      : null;

  return (
    <div className="shell profile-page">
      <p className="eyebrow">
        <Link href="/leaderboard">Leaderboard</Link> · Profile
      </p>

      <header className="profile-header">
        <Avatar login={profile.login} avatarUrl={profile.avatarUrl} frame={equippedFrame} />
        <div className="profile-identity">
          <h1>{profile.login}</h1>
          <div className="profile-badge-row">
            <TierBadge points={profile.totalPoints} />
            {!profile.profilePublic && profile.isOwner ? (
              <span className="chip">Private profile</span>
            ) : null}
          </div>
          {profile.isOwner ? (
            <div className="profile-owner-links">
              <Link href="/points">Points history</Link>
              <Link href="/settings/profile">Profile settings</Link>
            </div>
          ) : null}
        </div>
      </header>

      {!profile.profilePublic && profile.isOwner ? (
        <div className="notice" role="status">
          Your profile is private. Only you can see this page.
        </div>
      ) : null}

      <TierProgressPanel totalPoints={profile.totalPoints} />

      <dl className="facts-grid profile-stats">
        <div>
          <dt>Total points</dt>
          <dd className="mono">{formatPoints(profile.totalPoints)}</dd>
        </div>
        <div>
          <dt>This month</dt>
          <dd className="mono">{formatPoints(profile.monthPoints)}</dd>
        </div>
        <div>
          <dt>Merged PRs</dt>
          <dd className="mono">{formatPoints(profile.mergedPrCount)}</dd>
        </div>
        <div>
          <dt>Weekly streak</dt>
          <dd className="mono">
            {profile.streak.current} week{profile.streak.current === 1 ? "" : "s"} (best{" "}
            {profile.streak.best})
          </dd>
        </div>
      </dl>

      <DecorationShelf profile={profile} />
      <MergedPrList profile={profile} />
      <ActivityHeatmap profile={profile} now={now} />

      <p className="leaderboard-footnote">
        Totals come from the append-only points ledger, including any negative reversal entries.
      </p>
    </div>
  );
}
