"use client";

import { usePathname } from "next/navigation";
import { useEffect, useRef } from "react";

/**
 * Fire-and-forget first-party page-view beacon. Sends only the pathname to
 * our own origin, skips admin/API paths, and respects Do Not Track. No
 * cookies or local storage identifiers are used.
 */
export function AnalyticsBeacon() {
  const pathname = usePathname();
  const lastSent = useRef<string | null>(null);

  useEffect(() => {
    if (pathname === null || lastSent.current === pathname) return;
    lastSent.current = pathname;
    if (typeof navigator === "undefined") return;
    if (navigator.doNotTrack === "1") return;
    if (
      !pathname.startsWith("/") ||
      pathname.startsWith("//") ||
      pathname === "/admin" ||
      pathname.startsWith("/admin/") ||
      pathname === "/api" ||
      pathname.startsWith("/api/")
    ) {
      return;
    }
    void fetch("/api/analytics/collect", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ path: pathname }),
      credentials: "same-origin",
      keepalive: true,
    }).catch(() => {
      // Analytics failures must never affect browsing.
    });
  }, [pathname]);

  return null;
}
