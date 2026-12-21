"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { repoDetailHref } from "@/lib/repo-explorer";

export interface StageIssue {
  readonly id: string;
  readonly repoFullName: string;
  readonly number: number;
  readonly title: string;
  readonly rating: number;
  readonly points: number;
}

interface OctocatStageProps {
  readonly issues: readonly StageIssue[];
}

const CYCLE_MS = 4000;

function ArrowIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false" className="paper-icon">
      <path
        d="M5 12h13M13 6l6 6-6 6"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function OctocatMark() {
  return (
    <>
      <circle cx="12" cy="12.3" r="11.2" fill="#FFFFFF" />
      <path
        fill="#18181B"
        d="M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12"
      />
    </>
  );
}

/**
 * Cursor-tracking Octocat stage. It cycles through real open issues, pauses
 * while hovered or focused, and never invents a title: when no issues are
 * listed the stage explains that and links to the catalog.
 */
export function OctocatStage({ issues }: OctocatStageProps) {
  const [index, setIndex] = useState(0);
  const [paused, setPaused] = useState(false);
  const [reduced, setReduced] = useState(false);
  const [pulse, setPulse] = useState(0);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const gazeRef = useRef<HTMLSpanElement | null>(null);
  const target = useRef({ x: 0.35, y: -0.15 });
  const current = useRef({ x: 0.35, y: -0.15 });

  const count = issues.length;
  const safeIndex = count === 0 ? 0 : index % count;
  const issue = count === 0 ? null : (issues[safeIndex] ?? null);
  const shortName = issue?.repoFullName.split("/")[1] ?? "";

  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const query = window.matchMedia("(prefers-reduced-motion: reduce)");
    const apply = (): void => setReduced(query.matches);
    apply();
    query.addEventListener("change", apply);
    return () => query.removeEventListener("change", apply);
  }, []);

  useEffect(() => {
    if (reduced) return;
    // Skip the first frame too, before the media-query effect above reports reduce.
    if (
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    ) {
      return;
    }
    const svg = svgRef.current;
    let frame = 0;

    const handleMove = (event: PointerEvent): void => {
      if (event.pointerType === "touch") return;
      const element = svgRef.current;
      if (element === null) return;
      const rect = element.getBoundingClientRect();
      const dx = event.clientX - (rect.left + rect.width / 2);
      const dy = event.clientY - (rect.top + rect.height / 2);
      target.current = {
        x: Math.max(-1, Math.min(1, dx / 320)),
        y: Math.max(-1, Math.min(1, dy / 320)),
      };
      const angle = Math.round((Math.atan2(dy, dx) * 180) / Math.PI);
      const direction = dx > 40 ? "RIGHT" : dx < -40 ? "LEFT" : "CENTER";
      if (gazeRef.current !== null) {
        gazeRef.current.textContent = `GAZE: ${direction} (${angle}°)`;
      }
    };

    const tick = (): void => {
      const element = svgRef.current;
      if (element !== null) {
        current.current.x += (target.current.x - current.current.x) * 0.12;
        current.current.y += (target.current.y - current.current.y) * 0.12;
        const rotateY = (current.current.x * 22).toFixed(1);
        const rotateX = (-current.current.y * 16).toFixed(1);
        const translateX = (current.current.x * 8).toFixed(1);
        const translateY = (current.current.y * 5).toFixed(1);
        element.style.transform = `perspective(650px) rotateY(${rotateY}deg) rotateX(${rotateX}deg) translate(${translateX}px, ${translateY}px)`;
      }
      frame = window.requestAnimationFrame(tick);
    };

    window.addEventListener("pointermove", handleMove, { passive: true });
    frame = window.requestAnimationFrame(tick);
    return () => {
      window.removeEventListener("pointermove", handleMove);
      window.cancelAnimationFrame(frame);
      svg?.style.removeProperty("transform");
    };
  }, [reduced]);

  useEffect(() => {
    if (paused || reduced || count < 2) return;
    const timer = window.setInterval(() => {
      setIndex((value) => (value + 1) % count);
    }, CYCLE_MS);
    return () => window.clearInterval(timer);
  }, [paused, reduced, count]);

  function step(delta: number): void {
    if (count === 0) return;
    setIndex((value) => (value + delta + count) % count);
  }

  function handleCatClick(): void {
    setPulse((value) => value + 1);
  }

  const speech =
    count === 0
      ? '"No open issues listed yet."'
      : paused
        ? '"Paused — take your time."'
        : `"Next up: ${shortName}!"`;

  return (
    <article
      className={paused ? "paper-stage-card is-paused" : "paper-stage-card"}
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
    >
      <div className="paper-stage-telemetry">
        <span className="paper-stage-speech">{speech}</span>
        <span className="paper-stage-gaze" ref={gazeRef}>
          GAZE: CENTER (0°)
        </span>
      </div>

      <div className="paper-stage-cat">
        <span className="paper-halo" aria-hidden="true" />

        <span className="paper-ring-layer" aria-hidden="true">
          <svg
            viewBox="0 0 280 280"
            className="paper-orbit paper-orbit-outer"
            aria-hidden="true"
            focusable="false"
          >
            <circle
              cx="140"
              cy="140"
              r="132"
              fill="none"
              stroke="#E4E4E7"
              strokeWidth="1.2"
              strokeDasharray="5 7"
            />
            <circle cx="140" cy="8" r="3.5" fill="#18181B" />
            <circle cx="254" cy="206" r="3.5" fill="#059669" />
            <circle cx="26" cy="206" r="3.5" fill="#C2410C" />
          </svg>
        </span>

        <span className="paper-ring-layer" aria-hidden="true">
          <svg
            viewBox="0 0 280 280"
            className="paper-orbit paper-orbit-inner"
            aria-hidden="true"
            focusable="false"
          >
            <circle cx="140" cy="140" r="118" fill="none" stroke="#F4F4F5" strokeWidth="1.5" />
            <path
              d="M 140 22 A 118 118 0 0 1 223 56"
              fill="none"
              stroke="#E54D09"
              strokeWidth="2"
              strokeLinecap="round"
            />
            <path
              d="M 140 258 A 118 118 0 0 1 57 224"
              fill="none"
              stroke="#059669"
              strokeWidth="2"
              strokeLinecap="round"
            />
            <circle cx="258" cy="140" r="2.5" fill="#52525B" />
            <circle cx="22" cy="140" r="2.5" fill="#52525B" />
          </svg>
        </span>

        <span className="paper-orbit-badge paper-orbit-badge-1" aria-hidden="true">
          <span className="paper-status-dot" />
          PR ready
        </span>
        <span className="paper-orbit-badge paper-orbit-badge-2" aria-hidden="true">
          git push
        </span>
        <span className="paper-orbit-badge paper-orbit-badge-3" aria-hidden="true">
          ★ sync
        </span>

        <button
          type="button"
          className="paper-cat-button"
          onClick={handleCatClick}
          aria-label="Animate the Octocat"
        >
          <span className="paper-cat-float">
            <svg
              ref={svgRef}
              viewBox="0 0 24 24"
              className="paper-octocat"
              role="img"
              aria-label="GitHub Octocat turning toward your cursor"
            >
              <OctocatMark />
            </svg>
          </span>
        </button>

        {pulse > 0 ? (
          <>
            <span
              key={`pulse-a-${pulse}`}
              className="paper-pulse paper-pulse-a"
              aria-hidden="true"
            />
            <span
              key={`pulse-b-${pulse}`}
              className="paper-pulse paper-pulse-b"
              aria-hidden="true"
            />
          </>
        ) : null}
      </div>

      <div className="paper-stage-issue">
        <div className="paper-stage-issue-text" aria-live="polite">
          {issue === null ? (
            <div className="paper-stage-issue-swap">
              <span className="paper-stage-repo">Catalog</span>
              <span className="paper-stage-title">No open issues are listed yet.</span>
              <span className="paper-stage-meta">
                Add a repository, then the worker syncs its issues.
              </span>
            </div>
          ) : (
            <div key={issue.id} className="paper-stage-issue-swap">
              <span className="paper-stage-repo">
                {issue.repoFullName} · #{issue.number}
              </span>
              <span className="paper-stage-title">{issue.title}</span>
              <span className="paper-stage-meta">
                {issue.rating} rating · {issue.points} pts
              </span>
            </div>
          )}
        </div>

        <div className="paper-stage-controls">
          <button
            type="button"
            className="paper-icon-btn"
            onClick={() => step(-1)}
            disabled={count < 2}
            aria-label="Previous issue"
          >
            <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
              <path
                d="M15 5l-7 7 7 7"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </button>
          <button
            type="button"
            className="paper-icon-btn"
            onClick={() => step(1)}
            disabled={count < 2}
            aria-label="Next issue"
          >
            <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
              <path
                d="M9 5l7 7-7 7"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </button>
          {issue === null ? (
            <Link className="paper-btn paper-btn-primary paper-btn-sm" href="/repos">
              Browse repositories
            </Link>
          ) : (
            <a
              className="paper-btn paper-btn-primary paper-btn-sm"
              href={`/api/claims/start?issue=${encodeURIComponent(issue.id)}`}
            >
              <span>Work on this</span>
              <ArrowIcon />
            </a>
          )}
        </div>

        <div className="paper-stage-progress" aria-hidden="true">
          {count > 1 ? (
            <div key={`progress-${safeIndex}`} className="paper-stage-progress-fill" />
          ) : null}
        </div>
      </div>

      <div className="paper-stage-links">
        <Link href={issue === null ? "/repos" : repoDetailHref(issue.repoFullName)}>
          View repository
        </Link>
        <Link href="/issues">
          All issues <span aria-hidden="true">→</span>
        </Link>
      </div>
    </article>
  );
}
