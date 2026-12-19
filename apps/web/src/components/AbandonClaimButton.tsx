"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

interface AbandonClaimButtonProps {
  readonly issueId: string;
  readonly claimId: string;
}

/**
 * Abandons an active claim through the same-origin JSON endpoint. Frozen
 * rating/points stay untouched; the claim becomes `abandoned` and can be
 * reactivated later by claiming the issue again.
 */
export function AbandonClaimButton({ issueId, claimId }: AbandonClaimButtonProps) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const statusId = `abandon-status-${claimId}`;

  async function handleClick() {
    if (pending) return;
    setPending(true);
    setMessage(null);
    try {
      const response = await fetch("/api/claims/abandon", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ issueId }),
        credentials: "same-origin",
      });
      const payload = (await response.json().catch(() => null)) as {
        ok?: boolean;
        message?: string;
      } | null;
      if (response.ok && payload?.ok === true) {
        setMessage("Claim abandoned.");
        router.refresh();
        return;
      }
      setMessage(payload?.message ?? "Could not abandon this claim. Try again.");
    } catch {
      setMessage("Could not abandon this claim. Check your connection and try again.");
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="claim-action">
      <button
        type="button"
        className="btn"
        onClick={handleClick}
        disabled={pending}
        aria-busy={pending || undefined}
        aria-describedby={statusId}
      >
        {pending ? "Abandoning…" : "Abandon claim"}
      </button>
      <p id={statusId} className="claim-action-status" role="status" aria-live="polite">
        {message ?? ""}
      </p>
    </div>
  );
}
