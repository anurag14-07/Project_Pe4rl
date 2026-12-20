"use client";

import { useEffect, useState } from "react";

const MAX_X = 5;
const MAX_Y = 4;

function clamp(value: number, limit: number): number {
  return Math.max(-limit, Math.min(limit, value));
}

/**
 * Git Cat, the OSQuest hero mascot. Pupils follow the pointer relative to the
 * centre of the viewport. Motion is skipped when the visitor prefers reduced
 * motion or uses a coarse pointer; the illustration remains fully visible.
 */
export function GitCat() {
  const [gaze, setGaze] = useState({ x: 0, y: 0 });

  useEffect(() => {
    if (
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    ) {
      return;
    }

    let frame = 0;
    let next = { x: 0, y: 0 };

    const handleMove = (event: PointerEvent): void => {
      if (event.pointerType === "touch") return;
      const halfWidth = Math.max(window.innerWidth / 2, 1);
      const halfHeight = Math.max(window.innerHeight / 2, 1);
      next = {
        x: clamp(((event.clientX - halfWidth) / halfWidth) * MAX_X, MAX_X),
        y: clamp(((event.clientY - halfHeight) / halfHeight) * MAX_Y, MAX_Y),
      };
      if (frame !== 0) return;
      frame = window.requestAnimationFrame(() => {
        frame = 0;
        setGaze(next);
      });
    };

    window.addEventListener("pointermove", handleMove, { passive: true });
    return () => {
      window.removeEventListener("pointermove", handleMove);
      if (frame !== 0) window.cancelAnimationFrame(frame);
    };
  }, []);

  const eyeTransform = `translate(${gaze.x.toFixed(1)} ${gaze.y.toFixed(1)})`;

  return (
    <svg
      className="git-cat"
      viewBox="0 0 320 280"
      width="320"
      height="280"
      role="img"
      aria-labelledby="git-cat-title git-cat-desc"
    >
      <title id="git-cat-title">Git Cat</title>
      <desc id="git-cat-desc">
        A monochrome line-art cat sitting on a git branch, watching the cursor.
      </desc>

      {/* Sunburst halo */}
      <g className="git-cat-halo" stroke="currentColor" strokeWidth="1.5" opacity="0.18">
        {Array.from({ length: 16 }, (_, index) => {
          const angle = (index * Math.PI * 2) / 16;
          const inner = 124;
          const outer = index % 2 === 0 ? 150 : 140;
          return (
            <line
              key={angle}
              x1={160 + Math.cos(angle) * inner}
              y1={136 + Math.sin(angle) * inner}
              x2={160 + Math.cos(angle) * outer}
              y2={136 + Math.sin(angle) * outer}
            />
          );
        })}
      </g>

      {/* Git branch the cat sits on */}
      <g stroke="currentColor" strokeWidth="3" fill="none" strokeLinecap="round">
        <path d="M28 248h264" />
        <path d="M78 248c0-22 18-40 40-40" />
        <circle cx="28" cy="248" r="7" fill="#F9F9F9" />
        <circle cx="292" cy="248" r="7" fill="#F9F9F9" />
        <circle cx="118" cy="208" r="7" fill="#F9F9F9" />
      </g>

      {/* Tail */}
      <path
        className="git-cat-tail"
        d="M228 216c46 8 66-24 48-52-11-17-36-12-34 8 2 15 20 16 26 4"
        fill="none"
        stroke="currentColor"
        strokeWidth="10"
        strokeLinecap="round"
      />

      {/* Body */}
      <path
        d="M108 218c0-56 25-92 52-92s52 36 52 92Z"
        fill="#FFFFFF"
        stroke="currentColor"
        strokeWidth="4"
        strokeLinejoin="round"
      />
      <path
        d="M150 160v20M170 160v20"
        stroke="currentColor"
        strokeWidth="3"
        strokeLinecap="round"
      />

      {/* Head */}
      <g>
        <path
          d="M96 118 88 54l50 34c14-5 30-5 44 0l50-34-8 64c8 14 10 30 6 46-8 30-38 46-70 46s-62-16-70-46c-4-16-2-32 6-46Z"
          fill="#FFFFFF"
          stroke="currentColor"
          strokeWidth="4"
          strokeLinejoin="round"
        />
        {/* Inner ears */}
        <path
          d="m104 80-4-20 22 15M216 80l4-20-22 15"
          fill="none"
          stroke="currentColor"
          strokeWidth="3"
          strokeLinejoin="round"
        />

        {/* Eyes */}
        <g>
          <ellipse
            cx="136"
            cy="130"
            rx="18"
            ry="20"
            fill="#FFFFFF"
            stroke="currentColor"
            strokeWidth="3.5"
          />
          <ellipse
            cx="184"
            cy="130"
            rx="18"
            ry="20"
            fill="#FFFFFF"
            stroke="currentColor"
            strokeWidth="3.5"
          />
          <g transform={eyeTransform}>
            <ellipse cx="136" cy="131" rx="7" ry="10" fill="currentColor" />
            <ellipse cx="184" cy="131" rx="7" ry="10" fill="currentColor" />
            <circle cx="133.5" cy="127" r="2.2" fill="#FFFFFF" />
            <circle cx="181.5" cy="127" r="2.2" fill="#FFFFFF" />
          </g>
        </g>

        {/* Nose and mouth */}
        <path
          d="m154 150 6 5 6-5"
          fill="none"
          stroke="currentColor"
          strokeWidth="3"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path
          d="M160 155v6c0 5-4 8-9 8M160 161c0 5 4 8 9 8"
          fill="none"
          stroke="currentColor"
          strokeWidth="3"
          strokeLinecap="round"
        />

        {/* Whiskers */}
        <path
          d="M122 154 84 146M122 162 82 164M198 154l38-8M198 162l40 2"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.5"
          strokeLinecap="round"
        />

        {/* Git mark on forehead */}
        <g fill="currentColor">
          <circle cx="160" cy="102" r="4" />
          <circle cx="148" cy="94" r="2.5" />
          <circle cx="172" cy="94" r="2.5" />
          <path
            d="M148 94h12M160 102v-8M162 94h10"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
          />
        </g>
      </g>

      {/* Paws */}
      <g fill="#FFFFFF" stroke="currentColor" strokeWidth="4" strokeLinejoin="round">
        <rect x="112" y="214" width="34" height="22" rx="9" />
        <rect x="174" y="214" width="34" height="22" rx="9" />
      </g>
      <path
        d="M122 228h0M130 228h0M138 228h0M184 228h0M192 228h0M200 228h0"
        stroke="currentColor"
        strokeWidth="2.5"
        strokeLinecap="round"
      />

      {/* Branch node labels */}
      <g className="mono git-cat-labels" fill="currentColor" fontSize="10" letterSpacing="1">
        <text x="40" y="270">
          main
        </text>
        <text x="250" y="270">
          merge
        </text>
      </g>
    </svg>
  );
}
