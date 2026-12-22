/**
 * Pure geometry and token state for the global paper background canvas.
 *
 * The effect is decorative: a dot grid that ripples around the pointer, a
 * short-lived constellation between the nearest dots, and drifting git
 * commit/PR tokens. Everything here is deterministic or injectable so the
 * math can be unit tested without a DOM or canvas.
 */

export interface PaperPoint {
  readonly x: number;
  readonly y: number;
}

export interface BackgroundDot {
  /** Rest position in CSS pixels. */
  readonly ox: number;
  readonly oy: number;
  /** Current animated position; updated in place each frame. */
  x: number;
  y: number;
  readonly r: number;
}

export interface DotFrame {
  readonly x: number;
  readonly y: number;
  readonly highlighted: boolean;
}

export type CommitTokenTone = "emerald" | "orange" | "slate";

export interface CommitTokenLabel {
  readonly text: string;
  readonly tone: CommitTokenTone;
}

export interface CommitToken {
  readonly x: number;
  readonly y: number;
  readonly vy: number;
  readonly swayPhase: number;
  readonly swayAmp: number;
  readonly text: string;
  readonly tone: CommitTokenTone;
  readonly alpha: number;
  readonly pill: boolean;
}

export interface ConstellationLine {
  readonly ax: number;
  readonly ay: number;
  readonly bx: number;
  readonly by: number;
  readonly alpha: number;
}

export const PAPER_BACKGROUND = {
  /** Distance between dots in CSS pixels. */
  dotStep: 36,
  /** First dot offset from the top/left edge. */
  dotStart: 18,
  dotRadius: 1.3,
  dotActiveRadius: 1.85,
  /** Radius around the pointer where dots are pushed away. */
  cursorRadius: 140,
  cursorPush: 8,
  dotEase: 0.14,
  waveAmplitude: 1.2,
  waveFrequency: 0.015,
  constellationDistance: 56,
  constellationAlpha: 0.16,
  constellationWidth: 0.75,
  tokenCount: 12,
  tokenHoverRadius: 150,
  tokenHoverBoost: 0.25,
  tokenAlphaMax: 0.75,
  tokenWrapMargin: 24,
  tokenPillPaddingX: 6,
  tokenPillTop: 11,
  tokenPillHeight: 16,
  tokenPillRadius: 4,
  /**
   * System monospace stack. Production CSP is `font-src 'self'`, so the
   * original mock's IBM Plex Mono cannot be downloaded; the browser uses its
   * monospace fallback instead.
   */
  tokenFont: '500 11px ui-monospace, "SF Mono", SFMono-Regular, Menlo, Consolas, monospace',
} as const;

export const PAPER_BG_DOT_COLORS = {
  idle: "#E4E4E7",
  active: "#A1A1AA",
} as const;

export const PAPER_BG_CONSTELLATION_RGB = "229, 77, 9";
export const PAPER_BG_TOKEN_PILL_RGB = "244, 244, 245";

export const PAPER_BG_TOKEN_COLORS: Record<CommitTokenTone, string> = {
  emerald: "5, 150, 105",
  orange: "194, 65, 12",
  slate: "82, 82, 91",
};

export const PAPER_BG_TOKEN_LABELS: readonly CommitTokenLabel[] = [
  { text: "a4f9c", tone: "slate" },
  { text: "+14 -2", tone: "emerald" },
  { text: "PR #4821", tone: "orange" },
  { text: "main", tone: "slate" },
  { text: "✓ passed", tone: "emerald" },
  { text: "v0.6.4", tone: "slate" },
  { text: "7e3b1", tone: "slate" },
  { text: "git merge", tone: "orange" },
  { text: "+86 -12", tone: "emerald" },
  { text: "feat(core)", tone: "slate" },
  { text: "PR #4904", tone: "orange" },
  { text: "d92f0", tone: "slate" },
];

function finiteDimension(value: number): number {
  return Number.isFinite(value) ? Math.max(0, value) : 0;
}

/** Build the resting dot grid for a viewport-sized canvas. */
export function createBackgroundDots(width: number, height: number): BackgroundDot[] {
  const safeWidth = finiteDimension(width);
  const safeHeight = finiteDimension(height);
  const dots: BackgroundDot[] = [];
  for (let x = PAPER_BACKGROUND.dotStart; x < safeWidth; x += PAPER_BACKGROUND.dotStep) {
    for (let y = PAPER_BACKGROUND.dotStart; y < safeHeight; y += PAPER_BACKGROUND.dotStep) {
      dots.push({
        ox: x,
        oy: y,
        x,
        y,
        r: PAPER_BACKGROUND.dotRadius,
      });
    }
  }
  return dots;
}

/**
 * Move one dot toward its wave target, pushed away from the pointer when it is
 * close. The dot object is not mutated; the caller stores the returned frame.
 */
export function stepBackgroundDot(dot: BackgroundDot, mouse: PaperPoint, time: number): DotFrame {
  const dx = mouse.x - dot.ox;
  const dy = mouse.y - dot.oy;
  const distance = Math.hypot(dx, dy);

  const wave =
    Math.sin(
      time + dot.ox * PAPER_BACKGROUND.waveFrequency + dot.oy * PAPER_BACKGROUND.waveFrequency,
    ) * PAPER_BACKGROUND.waveAmplitude;
  let targetX = dot.ox;
  let targetY = dot.oy + wave;
  let highlighted = false;

  if (distance < PAPER_BACKGROUND.cursorRadius && distance > 1) {
    const push = (1 - distance / PAPER_BACKGROUND.cursorRadius) * PAPER_BACKGROUND.cursorPush;
    targetX -= (dx / distance) * push;
    targetY -= (dy / distance) * push;
    highlighted = true;
  }

  return {
    x: dot.x + (targetX - dot.x) * PAPER_BACKGROUND.dotEase,
    y: dot.y + (targetY - dot.y) * PAPER_BACKGROUND.dotEase,
    highlighted,
  };
}

/** Pair up nearby highlighted dots so the canvas can draw constellation lines. */
export function constellationLines(
  points: readonly PaperPoint[],
  maxDistance: number = PAPER_BACKGROUND.constellationDistance,
): ConstellationLine[] {
  const lines: ConstellationLine[] = [];
  const limit = Math.max(0, maxDistance);
  for (let first = 0; first < points.length; first += 1) {
    const a = points[first];
    if (a === undefined) continue;
    for (let second = first + 1; second < points.length; second += 1) {
      const b = points[second];
      if (b === undefined) continue;
      const distance = Math.hypot(a.x - b.x, a.y - b.y);
      if (distance >= limit) continue;
      lines.push({
        ax: a.x,
        ay: a.y,
        bx: b.x,
        by: b.y,
        alpha: (1 - distance / limit) * PAPER_BACKGROUND.constellationAlpha,
      });
    }
  }
  return lines;
}

/** Create drifting commit/PR tokens, reusing each label once. */
export function createCommitTokens(
  width: number,
  height: number,
  random: () => number = Math.random,
): CommitToken[] {
  const safeWidth = finiteDimension(width);
  const safeHeight = finiteDimension(height);
  const tokens: CommitToken[] = [];
  for (let index = 0; index < PAPER_BACKGROUND.tokenCount; index += 1) {
    const label = PAPER_BG_TOKEN_LABELS[index % PAPER_BG_TOKEN_LABELS.length];
    if (label === undefined) continue;
    tokens.push({
      x: random() * safeWidth,
      y: random() * safeHeight,
      vy: -(0.24 + random() * 0.24),
      swayPhase: random() * Math.PI * 2,
      swayAmp: 0.1 + random() * 0.14,
      text: label.text,
      tone: label.tone,
      alpha: 0.2 + random() * 0.14,
      pill: index % 4 === 0,
    });
  }
  return tokens;
}

/** Drift one token upward with a gentle sway, wrapping it to the bottom. */
export function stepCommitToken(
  token: CommitToken,
  width: number,
  height: number,
  time: number,
  random: () => number = Math.random,
): CommitToken {
  let x = token.x + Math.sin(time * 0.8 + token.swayPhase) * token.swayAmp;
  let y = token.y + token.vy;
  if (y < -PAPER_BACKGROUND.tokenWrapMargin) {
    y = finiteDimension(height) + PAPER_BACKGROUND.tokenWrapMargin;
    x = random() * finiteDimension(width);
  }
  return { ...token, x, y };
}

/** Tokens brighten slightly while the pointer is near them. */
export function commitTokenAlpha(token: CommitToken, mouse: PaperPoint): number {
  const distance = Math.hypot(mouse.x - token.x, mouse.y - token.y);
  const boost =
    distance < PAPER_BACKGROUND.tokenHoverRadius
      ? (1 - distance / PAPER_BACKGROUND.tokenHoverRadius) * PAPER_BACKGROUND.tokenHoverBoost
      : 0;
  return Math.min(PAPER_BACKGROUND.tokenAlphaMax, token.alpha + boost);
}

/** RGB triplet used in canvas `rgba(...)` strings for a token tone. */
export function tokenRgb(tone: CommitTokenTone): string {
  return PAPER_BG_TOKEN_COLORS[tone];
}
