import { describe, expect, it } from "vitest";
import {
  type CommitToken,
  commitTokenAlpha,
  constellationLines,
  createBackgroundDots,
  createCommitTokens,
  PAPER_BACKGROUND,
  PAPER_BG_TOKEN_LABELS,
  stepBackgroundDot,
  stepCommitToken,
  tokenRgb,
} from "./paper-background";

describe("createBackgroundDots", () => {
  it("lays out the 36px grid starting 18px in from each edge", () => {
    const dots = createBackgroundDots(100, 80);
    expect(dots).toHaveLength(6);
    expect(dots[0]).toEqual({ ox: 18, oy: 18, x: 18, y: 18, r: 1.3 });
    expect(dots.map((dot) => dot.ox)).toEqual([18, 18, 54, 54, 90, 90]);
    expect(dots.map((dot) => dot.oy)).toEqual([18, 54, 18, 54, 18, 54]);
  });

  it("returns no dots for empty or invalid dimensions", () => {
    expect(createBackgroundDots(0, 500)).toEqual([]);
    expect(createBackgroundDots(500, -10)).toEqual([]);
    expect(createBackgroundDots(Number.NaN, Number.POSITIVE_INFINITY)).toEqual([]);
    expect(createBackgroundDots(18, 18)).toEqual([]);
  });
});

describe("stepBackgroundDot", () => {
  const dot = { ox: 100, oy: 100, x: 100, y: 100, r: 1.3 };

  it("pushes dots away from a nearby pointer and highlights them", () => {
    const first = stepBackgroundDot(dot, { x: 110, y: 100 }, 0);
    expect(first.highlighted).toBe(true);
    expect(first.x).toBeCloseTo(98.96, 2);
    expect(first.x).toBeLessThan(100);
    expect(first.y).toBeGreaterThan(100);
    expect(dot.x).toBe(100);

    let current = dot;
    for (let frame = 0; frame < 60; frame += 1) {
      const next = stepBackgroundDot(current, { x: 110, y: 100 }, 0);
      current = { ...dot, x: next.x, y: next.y };
    }
    expect(current.x).toBeLessThan(94);
    expect(current.y).toBeGreaterThan(100.1);
  });

  it("leaves dots alone at the exact pointer position and when the pointer is far", () => {
    const onPointer = stepBackgroundDot(dot, { x: 100, y: 100 }, 0);
    expect(onPointer.highlighted).toBe(false);
    expect(onPointer.x).toBe(100);

    const far = stepBackgroundDot(dot, { x: 1000, y: 1000 }, 0);
    expect(far.highlighted).toBe(false);
    expect(far.x).toBe(100);
    expect(far.y).toBeCloseTo(100.024, 2);
  });
});

describe("constellationLines", () => {
  it("connects nearby dots with distance-scaled alpha", () => {
    const lines = constellationLines(
      [
        { x: 0, y: 0 },
        { x: 10, y: 0 },
        { x: 100, y: 0 },
      ],
      56,
    );
    expect(lines).toHaveLength(1);
    expect(lines[0]).toEqual({
      ax: 0,
      ay: 0,
      bx: 10,
      by: 0,
      alpha: (1 - 10 / 56) * PAPER_BACKGROUND.constellationAlpha,
    });
  });

  it("handles dense clusters, empty input and a zero distance limit", () => {
    const cluster = constellationLines(
      [
        { x: 0, y: 0 },
        { x: 10, y: 0 },
        { x: 0, y: 20 },
      ],
      56,
    );
    expect(cluster).toHaveLength(3);
    expect(constellationLines([], 56)).toEqual([]);
    expect(constellationLines([{ x: 0, y: 0 }], 56)).toEqual([]);
    expect(
      constellationLines(
        [
          { x: 0, y: 0 },
          { x: 0, y: 0 },
        ],
        0,
      ),
    ).toEqual([]);
  });
});

describe("createCommitTokens", () => {
  it("creates twelve tokens cycling labels, tones and pill flags", () => {
    const tokens = createCommitTokens(1000, 500, () => 0.5);
    expect(tokens).toHaveLength(PAPER_BACKGROUND.tokenCount);
    expect(new Set(tokens.map((token) => token.text)).size).toBe(PAPER_BG_TOKEN_LABELS.length);
    expect(tokens[0]).toEqual({
      x: 500,
      y: 250,
      vy: -0.36,
      swayPhase: Math.PI,
      swayAmp: 0.17,
      text: "a4f9c",
      tone: "slate",
      alpha: 0.27,
      pill: true,
    });
    expect(tokens[1]?.text).toBe("+14 -2");
    expect(tokens[1]?.tone).toBe("emerald");
    expect(tokens[1]?.pill).toBe(false);
    expect(tokens[2]?.text).toBe("PR #4821");
    expect(tokens[2]?.tone).toBe("orange");
    expect(tokens[2]?.pill).toBe(false);
    expect(tokens[4]?.text).toBe("✓ passed");
    expect(tokens[4]?.tone).toBe("emerald");
    expect(tokens[4]?.pill).toBe(true);
  });

  it("keeps tokens inside degenerate viewports", () => {
    const tokens = createCommitTokens(Number.NaN, -20, () => 0.5);
    expect(tokens).toHaveLength(12);
    for (const token of tokens) {
      expect(token.x).toBe(0);
      expect(token.y).toBe(0);
    }
  });
});

describe("stepCommitToken", () => {
  const token: CommitToken = {
    x: 100,
    y: 50,
    vy: -0.3,
    swayPhase: Math.PI / 2,
    swayAmp: 0.2,
    text: "main",
    tone: "slate",
    alpha: 0.3,
    pill: false,
  };

  it("drifts upward while swaying horizontally", () => {
    const next = stepCommitToken(token, 1000, 500, 0, () => 0.25);
    expect(next.x).toBeCloseTo(100.2, 6);
    expect(next.y).toBeCloseTo(49.7, 6);
    expect(token.x).toBe(100);
    expect(token.y).toBe(50);
  });

  it("wraps tokens above the top edge back to the bottom", () => {
    const next = stepCommitToken({ ...token, y: -23.8 }, 1000, 500, 0, () => 0.25);
    expect(next.y).toBe(524);
    expect(next.x).toBe(250);
    expect(stepCommitToken({ ...token, y: -23 }, 1000, 500, 0, () => 0.25).y).toBeCloseTo(-23.3, 6);
  });
});

describe("token appearance with CSP-safe fonts", () => {
  const token: CommitToken = {
    x: 100,
    y: 100,
    vy: -0.3,
    swayPhase: 0,
    swayAmp: 0.1,
    text: "main",
    tone: "slate",
    alpha: 0.3,
    pill: false,
  };

  it("boosts nearby token alpha and caps it", () => {
    expect(commitTokenAlpha(token, { x: 100, y: 100 })).toBeCloseTo(0.55, 6);
    expect(commitTokenAlpha(token, { x: 125, y: 100 })).toBeCloseTo(0.3 + (1 - 25 / 150) * 0.25, 6);
    expect(commitTokenAlpha({ ...token, alpha: 0.7 }, { x: 100, y: 100 })).toBe(0.75);
    expect(commitTokenAlpha(token, { x: 1000, y: 1000 })).toBe(0.3);
  });

  it("maps each tone to its RGB triplet", () => {
    expect(tokenRgb("emerald")).toBe("5, 150, 105");
    expect(tokenRgb("orange")).toBe("194, 65, 12");
    expect(tokenRgb("slate")).toBe("82, 82, 91");
  });

  it("uses a local system monospace stack instead of a CDN font", () => {
    expect(PAPER_BACKGROUND.tokenFont).toContain("ui-monospace");
    expect(PAPER_BACKGROUND.tokenFont).not.toContain("IBM Plex");
  });
});
