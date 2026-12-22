"use client";

import { useEffect, useRef, useState } from "react";
import { canvasPixelRatio } from "@/lib/net-field";
import {
  type BackgroundDot,
  type CommitToken,
  commitTokenAlpha,
  constellationLines,
  createBackgroundDots,
  createCommitTokens,
  PAPER_BACKGROUND,
  PAPER_BG_CONSTELLATION_RGB,
  PAPER_BG_DOT_COLORS,
  PAPER_BG_TOKEN_PILL_RGB,
  type PaperPoint,
  stepBackgroundDot,
  stepCommitToken,
  tokenRgb,
} from "@/lib/paper-background";

const TOKEN_TIME_STEP = 0.025;

/**
 * Decorative paper background rendered on every route: a dot grid that ripples
 * around the pointer, constellation lines between nearby dots and drifting git
 * commit/PR tokens.
 *
 * The canvas is fixed behind the page chrome and ignores pointer events, so it
 * never blocks links or forms. With `prefers-reduced-motion: reduce` it draws a
 * single static frame and skips the animation and pointer listeners.
 */
export function PaperBackground() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [reduced, setReduced] = useState(false);

  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const query = window.matchMedia("(prefers-reduced-motion: reduce)");
    const apply = (): void => setReduced(query.matches);
    apply();
    query.addEventListener("change", apply);
    return () => query.removeEventListener("change", apply);
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (canvas === null) return;
    const context = canvas.getContext("2d");
    if (context === null) return;
    const canvasElement: HTMLCanvasElement = canvas;
    const ctx: CanvasRenderingContext2D = context;

    const mouse: { x: number; y: number } = { x: 0, y: 0 };
    let dots: BackgroundDot[] = [];
    let tokens: CommitToken[] = [];
    let width = 1;
    let height = 1;
    let ratio = 1;
    let time = 0;
    let frame = 0;

    function resize(): void {
      width = Math.max(1, Math.round(window.innerWidth));
      height = Math.max(1, Math.round(window.innerHeight));
      ratio = canvasPixelRatio(window.devicePixelRatio);
      canvasElement.width = Math.max(1, Math.round(width * ratio));
      canvasElement.height = Math.max(1, Math.round(height * ratio));
      dots = createBackgroundDots(width, height);
      tokens = createCommitTokens(width, height);
    }

    function draw(animateTokens: boolean): void {
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
      ctx.clearRect(0, 0, width, height);
      time += TOKEN_TIME_STEP;

      const nearDots: PaperPoint[] = [];
      for (const dot of dots) {
        const next = stepBackgroundDot(dot, mouse, time);
        dot.x = next.x;
        dot.y = next.y;
        if (next.highlighted) nearDots.push({ x: next.x, y: next.y });

        ctx.fillStyle = next.highlighted ? PAPER_BG_DOT_COLORS.active : PAPER_BG_DOT_COLORS.idle;
        ctx.beginPath();
        ctx.arc(
          next.x,
          next.y,
          next.highlighted ? PAPER_BACKGROUND.dotActiveRadius : dot.r,
          0,
          Math.PI * 2,
        );
        ctx.fill();
      }

      if (nearDots.length > 1) {
        ctx.lineWidth = PAPER_BACKGROUND.constellationWidth;
        for (const line of constellationLines(nearDots)) {
          ctx.strokeStyle = `rgba(${PAPER_BG_CONSTELLATION_RGB}, ${line.alpha.toFixed(3)})`;
          ctx.beginPath();
          ctx.moveTo(line.ax, line.ay);
          ctx.lineTo(line.bx, line.by);
          ctx.stroke();
        }
      }

      ctx.font = PAPER_BACKGROUND.tokenFont;
      for (let index = 0; index < tokens.length; index += 1) {
        let token = tokens[index];
        if (token === undefined) continue;
        if (animateTokens) {
          token = stepCommitToken(token, width, height, time);
          tokens[index] = token;
        }

        const alpha = commitTokenAlpha(token, mouse);
        const rgb = tokenRgb(token.tone);
        if (token.pill) {
          const textWidth = ctx.measureText(token.text).width;
          ctx.fillStyle = `rgba(${PAPER_BG_TOKEN_PILL_RGB}, ${(alpha * 0.65).toFixed(2)})`;
          ctx.strokeStyle = `rgba(${rgb}, ${(alpha * 0.3).toFixed(2)})`;
          ctx.lineWidth = 1;
          ctx.beginPath();
          if (typeof ctx.roundRect === "function") {
            ctx.roundRect(
              token.x - PAPER_BACKGROUND.tokenPillPaddingX,
              token.y - PAPER_BACKGROUND.tokenPillTop,
              textWidth + PAPER_BACKGROUND.tokenPillPaddingX * 2,
              PAPER_BACKGROUND.tokenPillHeight,
              PAPER_BACKGROUND.tokenPillRadius,
            );
          } else {
            ctx.rect(
              token.x - PAPER_BACKGROUND.tokenPillPaddingX,
              token.y - PAPER_BACKGROUND.tokenPillTop,
              textWidth + PAPER_BACKGROUND.tokenPillPaddingX * 2,
              PAPER_BACKGROUND.tokenPillHeight,
            );
          }
          ctx.fill();
          ctx.stroke();
        }

        ctx.fillStyle = `rgba(${rgb}, ${alpha.toFixed(2)})`;
        ctx.fillText(token.text, token.x, token.y);
      }
    }

    const queryMatchesReduced =
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const animate = !(reduced || queryMatchesReduced);

    resize();
    mouse.x = width * 0.5;
    mouse.y = height * 0.5;

    if (!animate) {
      draw(false);
      const handleStaticResize = (): void => {
        resize();
        mouse.x = width * 0.5;
        mouse.y = height * 0.5;
        draw(false);
      };
      window.addEventListener("resize", handleStaticResize, { passive: true });
      return () => window.removeEventListener("resize", handleStaticResize);
    }

    const handleMove = (event: MouseEvent): void => {
      mouse.x = event.clientX;
      mouse.y = event.clientY;
    };
    const handleResize = (): void => {
      resize();
      draw(true);
    };
    const tick = (): void => {
      draw(true);
      frame = window.requestAnimationFrame(tick);
    };

    window.addEventListener("mousemove", handleMove, { passive: true });
    window.addEventListener("resize", handleResize, { passive: true });
    frame = window.requestAnimationFrame(tick);

    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener("mousemove", handleMove);
      window.removeEventListener("resize", handleResize);
    };
  }, [reduced]);

  return (
    <div aria-hidden="true">
      <canvas id="paper-bg-canvas" className="paper-bg-canvas" ref={canvasRef} />
    </div>
  );
}
