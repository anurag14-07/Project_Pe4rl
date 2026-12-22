"use client";

import Link from "next/link";
import { type MouseEvent, useRef } from "react";

/**
 * Home hero primary CTA. This is the supplied "Metallic Blue Explore Button"
 * design, kept as a single Next.js `Link` to `/projects` so navigation stays
 * semantic. The spread origin is set on `--spread-x`/`--spread-y` through
 * CSSOM, matching the supplied inline script without emitting inline styles.
 */
export function ExploreProjectsButton() {
  const linkRef = useRef<HTMLAnchorElement | null>(null);

  const setOrigin = (event: MouseEvent<HTMLAnchorElement>): void => {
    const element = linkRef.current;
    if (element === null) return;
    const rect = element.getBoundingClientRect();
    const x = ((event.clientX - rect.left) / rect.width) * 100;
    const y = ((event.clientY - rect.top) / rect.height) * 100;
    element.style.setProperty("--spread-x", `${x.toFixed(1)}%`);
    element.style.setProperty("--spread-y", `${y.toFixed(1)}%`);
  };

  return (
    <Link
      ref={linkRef}
      className="explore-metallic-btn"
      href="/projects"
      onMouseEnter={setOrigin}
      onMouseMove={setOrigin}
    >
      <span className="btn-label">Explore Projects</span>
      <svg
        className="btn-arrow"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.1"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M5 12h14" />
        <path d="m13 5 7 7-7 7" />
      </svg>
    </Link>
  );
}
