import type { TierProgress } from "@osquest/core";
import { tierForPoints } from "@/lib/gamification";

/** Small named tier badge derived from exact ledger points (never in-memory rank math). */
export function TierBadge({
  points,
  tier,
  className,
}: Readonly<{
  points?: string | number | bigint;
  tier?: TierProgress;
  className?: string;
}>) {
  const resolved = tier ?? tierForPoints(points ?? 0);
  const classes = ["tier-badge", resolved.key, className].filter(Boolean).join(" ");
  return (
    <span className={classes} data-tier={resolved.key} title={resolved.caption}>
      {resolved.name}
    </span>
  );
}
