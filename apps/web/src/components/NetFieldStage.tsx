"use client";

import Link from "next/link";
import { type ReactNode, useEffect, useRef, useState } from "react";
import type { RepoCardData } from "@/lib/data";
import { formatNumber, languageColorClass } from "@/lib/format";
import {
  canvasPixelRatio,
  createNetField,
  type NetField,
  type NetPointer,
  netCardOffsets,
  netEdges,
  pointerFromClient,
  stepNetField,
} from "@/lib/net-field";
import { repoDetailHref } from "@/lib/repo-explorer";

export interface NetFieldStageProps {
  readonly repos: readonly RepoCardData[];
  readonly children?: ReactNode;
}

const EDGE_DISTANCE = 150;
const POINTER_HIGHLIGHT = 190;
const MAX_CARDS = 6;
const MIN_NODES = 24;
const MAX_NODES = 64;
const AREA_PER_NODE = 24_000;
const NET_SEED = 20_261_221;

function nodeCount(width: number, height: number): number {
  return Math.max(MIN_NODES, Math.min(MAX_NODES, Math.round((width * height) / AREA_PER_NODE)));
}

/**
 * Cursor-reactive network stage for the home hero. A lightweight canvas draws
 * nodes and connecting edges that swirl around the pointer; real repository
 * cards (server-rendered links) ride the same displacement field via CSSOM
 * custom properties. With `prefers-reduced-motion` the net renders once,
 * statically, and no pointer or animation listeners are attached.
 */
export function NetFieldStage({ repos, children }: NetFieldStageProps) {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const cardRefs = useRef<(HTMLLIElement | null)[]>([]);
  const pointerRef = useRef<NetPointer | null>(null);
  const [reduced, setReduced] = useState(false);
  const cards = repos.slice(0, MAX_CARDS);

  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const query = window.matchMedia("(prefers-reduced-motion: reduce)");
    const apply = (): void => setReduced(query.matches);
    apply();
    query.addEventListener("change", apply);
    return () => query.removeEventListener("change", apply);
  }, []);

  useEffect(() => {
    const stage = stageRef.current;
    const canvas = canvasRef.current;
    if (stage === null || canvas === null) return;
    const context = canvas.getContext("2d");
    if (context === null) return;
    const stageElement: HTMLDivElement = stage;
    const canvasElement: HTMLCanvasElement = canvas;
    const ctx: CanvasRenderingContext2D = context;

    let width = 0;
    let height = 0;
    let ratio = 1;
    let field: NetField | null = null;
    let frame = 0;
    let last = 0;
    let cardCount = cards.length;

    function applyCardOffsets(current: NetField): void {
      const offsets = netCardOffsets(current, cardCount);
      for (let index = 0; index < offsets.length; index += 1) {
        const element = cardRefs.current[index];
        const offset = offsets[index];
        if (element === null || element === undefined || offset === undefined) continue;
        element.style.setProperty("--card-dx", `${offset.dx.toFixed(2)}px`);
        element.style.setProperty("--card-dy", `${offset.dy.toFixed(2)}px`);
        element.style.setProperty("--card-rot", `${offset.rotate.toFixed(2)}deg`);
      }
    }

    function resetCardOffsets(): void {
      for (const element of cardRefs.current) {
        if (element === null || element === undefined) continue;
        element.style.removeProperty("--card-dx");
        element.style.removeProperty("--card-dy");
        element.style.removeProperty("--card-rot");
      }
    }

    function draw(current: NetField): void {
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
      ctx.clearRect(0, 0, width, height);

      const edges = netEdges(current, EDGE_DISTANCE);
      ctx.lineWidth = 1;
      for (const edge of edges) {
        const first = current.points[edge[0]];
        const second = current.points[edge[1]];
        if (first === undefined || second === undefined) continue;
        const distance = Math.hypot(first.x - second.x, first.y - second.y);
        const alpha = Math.max(0, 1 - distance / EDGE_DISTANCE) * 0.24;
        ctx.strokeStyle = `rgba(24, 24, 27, ${alpha.toFixed(3)})`;
        ctx.beginPath();
        ctx.moveTo(first.x, first.y);
        ctx.lineTo(second.x, second.y);
        ctx.stroke();
      }

      const pointer = pointerRef.current;
      const pointerActive = pointer?.active === true;
      const px = pointerActive && pointer !== null ? pointer.x * width : 0;
      const py = pointerActive && pointer !== null ? pointer.y * height : 0;

      for (const point of current.points) {
        let color = "rgba(24, 24, 27, 0.44)";
        if (pointerActive) {
          const distance = Math.hypot(point.x - px, point.y - py);
          if (distance < POINTER_HIGHLIGHT) {
            const strength = 1 - distance / POINTER_HIGHLIGHT;
            color = `rgba(194, 65, 12, ${(0.32 + strength * 0.55).toFixed(3)})`;
          }
        }
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.arc(point.x, point.y, point.radius, 0, Math.PI * 2);
        ctx.fill();
      }

      if (pointerActive) {
        ctx.strokeStyle = "rgba(229, 77, 9, 0.32)";
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.arc(px, py, 18, 0, Math.PI * 2);
        ctx.stroke();
        ctx.fillStyle = "rgba(229, 77, 9, 0.82)";
        ctx.beginPath();
        ctx.arc(px, py, 3, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    function resize(): void {
      const rect = stageElement.getBoundingClientRect();
      const nextWidth = Math.max(1, Math.round(rect.width));
      const nextHeight = Math.max(1, Math.round(rect.height));
      if (field !== null && nextWidth === width && nextHeight === height) return;
      width = nextWidth;
      height = nextHeight;
      ratio = canvasPixelRatio(window.devicePixelRatio);
      canvasElement.width = Math.max(1, Math.round(width * ratio));
      canvasElement.height = Math.max(1, Math.round(height * ratio));
      field = createNetField({
        width,
        height,
        count: nodeCount(width, height),
        seed: NET_SEED,
      });
      draw(field);
      applyCardOffsets(field);
    }

    cardCount = cards.length;
    resize();

    const observer =
      typeof ResizeObserver === "function" ? new ResizeObserver(() => resize()) : null;
    observer?.observe(stageElement);
    window.addEventListener("resize", resize);

    const queryMatchesReduced =
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduced || queryMatchesReduced) {
      resetCardOffsets();
      if (field !== null) draw(field);
      return () => {
        observer?.disconnect();
        window.removeEventListener("resize", resize);
      };
    }

    const handleMove = (event: PointerEvent): void => {
      if (event.pointerType === "touch") return;
      const rect = stageElement.getBoundingClientRect();
      pointerRef.current = pointerFromClient({
        clientX: event.clientX,
        clientY: event.clientY,
        left: rect.left,
        top: rect.top,
        width: rect.width,
        height: rect.height,
      });
    };
    const clearPointer = (): void => {
      pointerRef.current = null;
    };

    window.addEventListener("pointermove", handleMove, { passive: true });
    window.addEventListener("pointerleave", clearPointer, { passive: true });
    window.addEventListener("blur", clearPointer);

    const tick = (now: number): void => {
      if (field === null) return;
      const dt = last === 0 ? 16.67 : now - last;
      last = now;
      field = stepNetField(field, { pointer: pointerRef.current, dtMs: dt });
      draw(field);
      applyCardOffsets(field);
      frame = window.requestAnimationFrame(tick);
    };
    frame = window.requestAnimationFrame(tick);

    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener("pointermove", handleMove);
      window.removeEventListener("pointerleave", clearPointer);
      window.removeEventListener("blur", clearPointer);
      window.removeEventListener("resize", resize);
      observer?.disconnect();
      resetCardOffsets();
    };
  }, [cards.length, reduced]);

  return (
    <div className="home-net" ref={stageRef}>
      <div aria-hidden="true">
        <canvas className="home-net-canvas" ref={canvasRef} />
      </div>
      <div className="home-net-vignette" aria-hidden="true" />
      <ul className="home-net-cards" aria-label="Featured repositories">
        {cards.map((repo, index) => (
          <li
            key={repo.id}
            className={`home-net-card-slot home-net-card-slot-${index + 1}`}
            ref={(element) => {
              cardRefs.current[index] = element;
            }}
          >
            <Link className="home-net-card" href={repoDetailHref(repo.fullName)}>
              <span className="home-net-card-head">
                <span className="home-net-card-name mono">
                  {repo.owner}/{repo.name}
                </span>
                <span className="home-net-card-stars mono">
                  <span aria-hidden="true">★</span> {formatNumber(repo.stars)}
                </span>
              </span>
              <span className="home-net-card-summary">
                {repo.summary ?? repo.description ?? "Hand-reviewed open-source repository."}
              </span>
              <span className="home-net-card-meta mono">
                <span
                  className={`paper-lang-dot ${languageColorClass(repo.primaryLanguage)}`}
                  aria-hidden="true"
                />
                {repo.primaryLanguage ?? "Other"}
                {repo.beginnerIssueCount > 0 ? (
                  <> · {formatNumber(repo.beginnerIssueCount)} good first issues</>
                ) : null}
              </span>
            </Link>
          </li>
        ))}
      </ul>
      {children}
    </div>
  );
}
