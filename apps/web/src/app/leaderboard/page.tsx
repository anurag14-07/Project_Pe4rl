import {
  InvalidCursorError,
  type LeaderboardEntry,
  type LeaderboardLanguageOption,
  type Page,
} from "@osquest/db";
import type { Metadata } from "next";
import Link from "next/link";
import { JumpToMe } from "@/components/JumpToMe";
import { Pagination } from "@/components/Pagination";
import { TierBadge } from "@/components/TierBadge";
import type { SearchParamsInput } from "@/lib/filters";
import {
  formatPoints,
  LEADERBOARD_PERIOD_LABELS,
  LEADERBOARD_PERIODS,
  type LeaderboardParams,
  leaderboardHref,
  leaderboardPageParams,
  parseLeaderboardParams,
} from "@/lib/gamification";
import { getCachedLeaderboardLanguages, getCachedLeaderboardPage } from "@/lib/gamification-data";
import { pageTitle } from "@/lib/site";

export const metadata: Metadata = {
  title: pageTitle("Leaderboard"),
  description:
    "See OSQuest contributors ranked by points earned from merged pull requests that close claimed open-source issues.",
};

/**
 * Leaderboard reads are cached for a short window over materialized views.
 * HTML rendering is dynamic for the per-request CSP nonce; the data cache
 * lives in getCachedLeaderboardPage/getCachedLeaderboardLanguages.
 */

interface LoadedLeaderboard {
  readonly page: Page<LeaderboardEntry>;
  readonly invalidCursor: boolean;
}

function effectiveParams(
  params: LeaderboardParams,
  language: string | undefined,
): LeaderboardParams {
  if (params.period === "language" && language !== undefined) {
    return { ...params, language };
  }
  return params;
}

async function loadLeaderboard(params: LeaderboardParams): Promise<LoadedLeaderboard> {
  try {
    return { page: await getCachedLeaderboardPage(params), invalidCursor: false };
  } catch (error) {
    const isInvalidCursor =
      error instanceof InvalidCursorError ||
      (error instanceof Error && error.name === "InvalidCursorError");
    if (!isInvalidCursor || params.cursor === undefined) throw error;
    const firstPage: LeaderboardParams = {
      period: params.period,
      ...(params.period === "monthly" && params.month !== undefined ? { month: params.month } : {}),
      ...(params.period === "language" && params.language !== undefined
        ? { language: params.language }
        : {}),
    };
    return { page: await getCachedLeaderboardPage(firstPage), invalidCursor: true };
  }
}

function tabHref(
  period: (typeof LEADERBOARD_PERIODS)[number],
  params: LeaderboardParams,
  language: string | undefined,
): string {
  if (period === "monthly") {
    return leaderboardHref({
      period,
      ...(params.month !== undefined ? { month: params.month } : {}),
    });
  }
  if (period === "language") {
    return leaderboardHref({
      period,
      ...(language !== undefined ? { language } : {}),
    });
  }
  return "/leaderboard";
}

function Avatar({ entry }: Readonly<{ entry: LeaderboardEntry }>) {
  if (entry.avatarUrl !== null) {
    return (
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
    );
  }
  return (
    <span className="leaderboard-avatar avatar-fallback" aria-hidden="true">
      {entry.login.slice(0, 1).toUpperCase()}
    </span>
  );
}

function LeaderboardTable({
  items,
  caption,
}: Readonly<{ items: readonly LeaderboardEntry[]; caption: string }>) {
  return (
    <div className="leaderboard-table-wrap">
      <table className="leaderboard-table">
        <caption className="visually-hidden">{caption}</caption>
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
          {items.map((entry) => (
            <tr key={entry.userId}>
              <td className="mono">#{formatPoints(entry.rank)}</td>
              <td>
                <Avatar entry={entry} />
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
  );
}

export default async function LeaderboardPage({
  searchParams,
}: Readonly<{ searchParams: Promise<SearchParamsInput> }>) {
  const params = parseLeaderboardParams(await searchParams);
  const languages: LeaderboardLanguageOption[] = await getCachedLeaderboardLanguages();

  let language: string | undefined;
  if (params.period === "language") {
    language = params.language ?? languages[0]?.language;
  }
  const queryParams = effectiveParams(params, language);

  let loaded: LoadedLeaderboard;
  if (params.period === "language" && language === undefined) {
    loaded = { page: { items: [], nextCursor: null }, invalidCursor: false };
  } else {
    loaded = await loadLeaderboard(queryParams);
  }
  const { page, invalidCursor } = loaded;
  const activePeriod = params.period;

  return (
    <div className="shell leaderboard-page">
      <header className="page-heading">
        <p className="eyebrow">Gamification</p>
        <h1>Leaderboard</h1>
        <p className="lede">
          Contributors ranked by points earned from merged pull requests. Ties break by who reached
          the score first, then by GitHub login.
        </p>
      </header>

      <nav className="leaderboard-tabs" aria-label="Leaderboard periods">
        {LEADERBOARD_PERIODS.map((period) => (
          <Link
            key={period}
            href={tabHref(period, params, language)}
            className={period === activePeriod ? "leaderboard-tab is-active" : "leaderboard-tab"}
            aria-current={period === activePeriod ? "page" : undefined}
          >
            {LEADERBOARD_PERIOD_LABELS[period]}
          </Link>
        ))}
      </nav>

      {activePeriod === "language" ? (
        <form className="leaderboard-language-form" action="/leaderboard" method="get">
          <input type="hidden" name="period" value="language" />
          <label htmlFor="leaderboard-language">Primary language</label>
          <select
            id="leaderboard-language"
            name="language"
            defaultValue={language ?? ""}
            disabled={languages.length === 0}
          >
            {languages.length === 0 ? <option value="">No languages yet</option> : null}
            {languages.map((option) => (
              <option key={option.language} value={option.language}>
                {option.language} ({formatPoints(option.userCount)})
              </option>
            ))}
          </select>
          <button type="submit" className="btn">
            View
          </button>
        </form>
      ) : null}

      {activePeriod === "monthly" && queryParams.month !== undefined ? (
        <p className="leaderboard-period-note mono">Showing {queryParams.month}</p>
      ) : null}

      {invalidCursor ? (
        <div className="notice" role="status">
          That page link was no longer valid, so we started from the top of this leaderboard.
        </div>
      ) : null}

      <div className="leaderboard-toolbar">
        <JumpToMe
          period={queryParams.period}
          {...(queryParams.period === "monthly" && queryParams.month !== undefined
            ? { month: queryParams.month }
            : {})}
          {...(queryParams.period === "language" && queryParams.language !== undefined
            ? { language: queryParams.language }
            : {})}
        />
      </div>

      {page.items.length === 0 ? (
        <div className="empty-state">
          {activePeriod === "language" && language === undefined ? (
            <p>No language leaderboards are available yet.</p>
          ) : (
            <p>
              No ranked contributors on this board yet. Merged PRs that earn points appear here
              after the next leaderboard refresh.
            </p>
          )}
        </div>
      ) : (
        <LeaderboardTable
          items={page.items}
          caption={`${LEADERBOARD_PERIOD_LABELS[activePeriod]} leaderboard`}
        />
      )}

      <Pagination
        path="/leaderboard"
        params={leaderboardPageParams(queryParams)}
        nextCursor={page.nextCursor}
      />

      <p className="leaderboard-footnote">
        Every total is the sum of the append-only points ledger. Learn how ratings become points on{" "}
        <Link href="/how-points-work">How points work</Link>.
      </p>
    </div>
  );
}
