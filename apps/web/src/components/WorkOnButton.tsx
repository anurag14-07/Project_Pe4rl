"use client";

import { useState } from "react";

interface WorkOnButtonProps {
  readonly issueId: string;
  readonly disabled?: boolean;
  readonly disabledReason?: string;
}

/**
 * Primary claim action. Links to /api/claims/start?issue={id}, which sends
 * signed-out visitors through the /login interstitial (same-origin
 * callbackUrl preserves this exact URL), records the claim server-side, and
 * only then redirects to the GitHub issue. Clicking switches to a loading
 * label; disabled state explains itself via title and an adjacent note
 * rendered by the parent.
 */
export function WorkOnButton({ issueId, disabled = false, disabledReason }: WorkOnButtonProps) {
  const [pending, setPending] = useState(false);
  if (disabled) {
    return (
      <button
        type="button"
        className="btn btn-work"
        disabled
        title={disabledReason}
        aria-disabled="true"
      >
        Work on this
      </button>
    );
  }
  return (
    <a
      href={`/api/claims/start?issue=${encodeURIComponent(issueId)}`}
      className="btn btn-work"
      data-testid="work-on"
      aria-busy={pending || undefined}
      onClick={() => setPending(true)}
    >
      {pending ? "Opening…" : "Work on this"}
    </a>
  );
}
