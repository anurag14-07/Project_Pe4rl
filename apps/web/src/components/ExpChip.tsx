import { formatPoints, tierForPoints } from "@/lib/gamification";
import type { Viewer } from "@/lib/viewer";

export interface ExpChipProps {
  readonly viewer: Viewer;
}

function ExpEmblem() {
  return (
    <svg className="exp-chip-emblem" viewBox="0 0 40 40" aria-hidden="true" focusable="false">
      <polygon
        points="20,2 35,10.5 35,29.5 20,38 5,29.5 5,10.5"
        fill="#18181b"
        stroke="#f59e0b"
        strokeWidth="2"
        strokeLinejoin="round"
      />
      <polygon
        points="20,8 30,13.5 30,26.5 20,32 10,26.5 10,13.5"
        fill="none"
        stroke="rgba(255,255,255,0.22)"
        strokeWidth="1"
      />
      <path
        d="M20 10.5l2.9 5.9 6.5.9-4.7 4.6 1.1 6.5L20 25.3l-5.8 3.1 1.1-6.5-4.7-4.6 6.5-.9z"
        fill="#fbbf24"
      />
    </svg>
  );
}

/**
 * Game-style EXP HUD pill: hexagonal star emblem, exact ledger total from the
 * viewer and a native `<progress>` bar for tier progress (no inline styles, so
 * it is CSP-safe and fully server-rendered).
 */
export function ExpChip({ viewer }: ExpChipProps) {
  const tier = tierForPoints(viewer.expTotal);
  const progress = Math.round(tier.progressRatio * 100);
  const nextCopy =
    tier.nextName !== null && tier.pointsToNext !== null
      ? `${formatPoints(tier.pointsToNext)} EXP to ${tier.nextName}`
      : "Top tier reached";

  return (
    <section
      className="exp-chip"
      aria-label={`${viewer.expTotalFormatted} EXP — ${tier.name} tier`}
    >
      <ExpEmblem />
      <div className="exp-chip-body">
        <div className="exp-chip-total-row">
          <span className="exp-chip-total">{viewer.expTotalFormatted}</span>
          <span className="exp-chip-unit">EXP</span>
        </div>
        <div className="exp-chip-meta">
          <span className="exp-chip-tier">{tier.name}</span>
          <progress
            className="exp-chip-progress"
            max={100}
            value={progress}
            aria-label={`${tier.name} tier progress: ${nextCopy}`}
          />
        </div>
      </div>
    </section>
  );
}
