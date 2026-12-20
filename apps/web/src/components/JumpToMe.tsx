"use client";

import type { LeaderboardEntry, LeaderboardPosition, Page } from "@osquest/db";
import Link from "next/link";
import { useState } from "react";
import { TierBadge } from "@/components/TierBadge";
import { formatPoints, type LeaderboardPeriod, leaderboardHref } from "@/lib/gamification";

interface JumpToMeProps {
  readonly period: LeaderboardPeriod;
  readonly month?: string;
  readonly language?: string;
}

interface JumpResult {
  readonly position: LeaderboardPosition;
  readonly page: Page<LeaderboardEntry>;
}

function meApiUrl({ period, month, language }: JumpToMeProps): string {
  const search = new URLSearchParams({ period });
  if (period === "monthly" && month !== undefined) search.set("month", month);
  if (period === "language" && language !== undefined) search.set("language", language);
  return `/api/leaderboard/me?${search.toString()}`;
}

/**
 * "Jump to me" without making the cached leaderboard page request-aware. The
 * client asks the auth-gated API for the signed-in user's absolute SQL rank
 * and a keyset page starting at their row (startAtUserId, never OFFSET).
 */
export function JumpToMe(props: JumpToMeProps) {
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [result, setResult] = useState<JumpResult | null>(null);

  async function handleJump(): Promise<void> {
    if (pending) return;
    setPending(true);
    setMessage(null);
    try {
      const response = await fetch(meApiUrl(props), {
        method: "GET",
        headers: { accept: "application/json" },
        credentials: "same-origin",
        cache: "no-store",
      });
      const payload = (await response.json()) as
        | { ok: true; position: LeaderboardPosition | null; page?: Page<LeaderboardEntry> }
        | { ok: false; error?: string };
      if (!response.ok || !("ok" in payload) || payload.ok !== true) {
        if (response.status === 401) {
          setMessage("Sign in with GitHub to jump to your rank on the leaderboard.");
        } else if (response.status === 403) {
          setMessage("Leaderboard access is unavailable for this account.");
        } else {
          setMessage("Could not load your leaderboard position. Try again shortly.");
        }
        return;
      }
      if (payload.position === null || payload.page === undefined) {
        setMessage(
          "You are not on this leaderboard yet. Merged PRs that earn points will place you here.",
        );
        return;
      }
      setResult({ position: payload.position, page: payload.page });
    } catch {
      setMessage("Could not load your leaderboard position. Try again shortly.");
    } finally {
      setPending(false);
    }
  }

  const continuation =
    result !== null && result.page.nextCursor !== null
      ? leaderboardHref({
          period: props.period,
          ...(props.month !== undefined ? { month: props.month } : {}),
          ...(props.language !== undefined ? { language: props.language } : {}),
          cursor: result.page.nextCursor,
        })
      : null;

  return (
    <div className="jump-to-me">
      <button type="button" className="btn btn-primary" onClick={handleJump} disabled={pending}>
        {pending ? "Finding your rank..." : "Jump to me"}
      </button>
      {message !== null ? (
        <p className="jump-message" role="status">
          {message}
        </p>
      ) : null}
      {result !== null ? (
        <section className="jump-panel" aria-label="Your leaderboard position">
          <p>
            You are <strong>#{formatPoints(result.position.rank)}</strong> with{" "}
            <strong>{formatPoints(result.position.totalPoints)} points</strong>.
          </p>
          <div className="leaderboard-table-wrap">
            <table className="leaderboard-table">
              <caption>Your position and nearby ranks</caption>
              <thead>
                <tr>
                  <th scope="col">Rank</th>
                  <th scope="col">Avatar</th>
                  <th scope="col">Login</th>
                  <th scope="col">Tier</th>
                  <th scope="col">Points</th>
                  <th scope="col">Merged PRs</th>
                </tr>
              </thead>
              <tbody>
                {result.page.items.map((entry) => (
                  <tr key={entry.userId}>
                    <td className="mono">#{formatPoints(entry.rank)}</td>
                    <td>
                      {entry.avatarUrl !== null ? (
                        <>
                          {/* biome-ignore lint/performance/noImgElement: GitHub avatar URLs are external and intentionally not optimized. */}
                          <img
                            className="leaderboard-avatar"
                            src={entry.avatarUrl}
                            alt=""
                            width={36}
                            height={36}
                            loading="lazy"
                            referrerPolicy="no-referrer"
                          />
                        </>
                      ) : (
                        <span className="leaderboard-avatar avatar-fallback" aria-hidden="true">
                          {entry.login.slice(0, 1).toUpperCase()}
                        </span>
                      )}
                    </td>
                    <td>
                      <Link href={`/u/${encodeURIComponent(entry.login)}`}>{entry.login}</Link>
                    </td>
                    <td>
                      <TierBadge points={entry.totalPoints} />
                    </td>
                    <td className="mono">{formatPoints(entry.totalPoints)}</td>
                    <td className="mono">{formatPoints(entry.eventCount)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {continuation !== null ? (
            <p>
              <Link href={continuation}>Continue from here</Link>
            </p>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}
