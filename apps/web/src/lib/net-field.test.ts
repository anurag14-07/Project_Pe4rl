import { describe, expect, it } from "vitest";
import {
  canvasPixelRatio,
  createNetField,
  netCardOffsets,
  netEdges,
  pointerFromClient,
  stepNetField,
} from "./net-field";

describe("createNetField", () => {
  it("builds a deterministic bounded field from the same seed", () => {
    const first = createNetField({ width: 1200, height: 800, count: 30, seed: 7 });
    const second = createNetField({ width: 1200, height: 800, count: 30, seed: 7 });
    const other = createNetField({ width: 1200, height: 800, count: 30, seed: 8 });

    expect(first).toEqual(second);
    expect(first).not.toEqual(other);
    expect(first.points).toHaveLength(30);
    expect(first.timeMs).toBe(0);
    for (const point of first.points) {
      expect(point.hx).toBeGreaterThanOrEqual(0);
      expect(point.hx).toBeLessThanOrEqual(1200);
      expect(point.hy).toBeGreaterThanOrEqual(0);
      expect(point.hy).toBeLessThanOrEqual(800);
      expect(point.x).toBe(point.hx);
      expect(point.y).toBe(point.hy);
      expect(point.radius).toBeGreaterThanOrEqual(1.2);
      expect(point.radius).toBeLessThanOrEqual(2.9);
    }
  });

  it("clamps degenerate dimensions and node counts", () => {
    const tiny = createNetField({ width: 0, height: -5, count: 1 });
    expect(tiny.width).toBe(1);
    expect(tiny.height).toBe(1);
    expect(tiny.points).toHaveLength(4);
    expect(createNetField({ width: 100, height: 100, count: 999 }).points).toHaveLength(160);
  });
});

describe("stepNetField", () => {
  it("pushes nearby nodes away from an active pointer and springs them back", () => {
    const field = createNetField({ width: 1000, height: 600, count: 40, seed: 11 });
    const target = field.points[0];
    if (target === undefined) throw new Error("missing node");
    const pointer = { x: target.hx / 1000, y: target.hy / 600, active: true };

    let current = field;
    for (let frame = 0; frame < 30; frame += 1) {
      current = stepNetField(current, { pointer, dtMs: 16.67 });
    }
    const moved = current.points[0];
    if (moved === undefined) throw new Error("missing node after step");
    const displacement = Math.hypot(moved.x - moved.hx, moved.y - moved.hy);
    expect(displacement).toBeGreaterThan(0.5);
    expect(current.timeMs).toBeGreaterThan(400);

    let settled = current;
    for (let frame = 0; frame < 600; frame += 1) {
      settled = stepNetField(settled, { pointer: null, dtMs: 16.67 });
    }
    const home = settled.points[0];
    if (home === undefined) throw new Error("missing node after settle");
    expect(Math.hypot(home.x - home.hx, home.y - home.hy)).toBeLessThan(displacement);
  });

  it("is pure and no-ops for reduced motion or non-positive dt", () => {
    const field = createNetField({ width: 800, height: 600, count: 12, seed: 3 });
    const snapshot = structuredClone(field);
    expect(stepNetField(field, { pointer: { x: 0.5, y: 0.5, active: true }, dtMs: 16 })).not.toBe(
      field,
    );
    expect(stepNetField(field, { pointer: null, dtMs: 16, reducedMotion: true })).toBe(field);
    expect(stepNetField(field, { pointer: null, dtMs: 0 })).toBe(field);
    expect(field).toEqual(snapshot);
  });
});

describe("netEdges", () => {
  it("lists only pairs within the distance limit", () => {
    const field = createNetField({ width: 400, height: 400, count: 10, seed: 5 });
    const edges = netEdges(field, 150);
    expect(edges.length).toBeGreaterThan(0);
    for (const [a, b] of edges) {
      const first = field.points[a];
      const second = field.points[b];
      if (first === undefined || second === undefined) throw new Error("bad edge index");
      expect(Math.hypot(first.x - second.x, first.y - second.y)).toBeLessThanOrEqual(150);
    }
    expect(netEdges(field, 0)).toEqual([]);
  });
});

describe("netCardOffsets", () => {
  it("stays zero for a resting field and clamps motion around the pointer", () => {
    const resting = createNetField({ width: 1000, height: 600, count: 30, seed: 2 });
    expect(netCardOffsets(resting, 4)).toHaveLength(4);
    for (const offset of netCardOffsets(resting, 4)) {
      expect(Math.abs(offset.dx)).toBeLessThan(1e-9);
      expect(Math.abs(offset.dy)).toBeLessThan(1e-9);
      expect(offset.rotate).toBe(0);
    }

    let pushed = resting;
    const pointer = { x: 0.12, y: 0.26, active: true };
    for (let frame = 0; frame < 120; frame += 1) {
      pushed = stepNetField(pushed, { pointer, dtMs: 16.67 });
    }
    const offsets = netCardOffsets(pushed, 6);
    expect(offsets).toHaveLength(6);
    expect(offsets.some((offset) => Math.abs(offset.dx) > 0.1 || Math.abs(offset.dy) > 0.1)).toBe(
      true,
    );
    for (const offset of offsets) {
      expect(Math.abs(offset.dx)).toBeLessThanOrEqual(26);
      expect(Math.abs(offset.dy)).toBeLessThanOrEqual(20);
      expect(Math.abs(offset.rotate)).toBeLessThanOrEqual(3);
    }
    expect(netCardOffsets(pushed, 0)).toEqual([]);
  });
});

describe("pointerFromClient", () => {
  it("normalizes and clamps pointer coordinates", () => {
    expect(
      pointerFromClient({
        clientX: 150,
        clientY: 100,
        left: 100,
        top: 50,
        width: 100,
        height: 100,
      }),
    ).toEqual({ x: 0.5, y: 0.5, active: true });
    expect(
      pointerFromClient({ clientX: -300, clientY: 900, left: 0, top: 0, width: 100, height: 100 }),
    ).toEqual({ x: 0, y: 1, active: true });
    expect(
      pointerFromClient({ clientX: 1, clientY: 1, left: 0, top: 0, width: 0, height: 100 }),
    ).toBeNull();
    expect(
      pointerFromClient({
        clientX: Number.NaN,
        clientY: 1,
        left: 0,
        top: 0,
        width: 100,
        height: 100,
      }),
    ).toBeNull();
  });
});

describe("canvasPixelRatio", () => {
  it("caps the backing scale at 2x", () => {
    expect(canvasPixelRatio(undefined)).toBe(1);
    expect(canvasPixelRatio(1.5)).toBe(1.5);
    expect(canvasPixelRatio(3)).toBe(2);
    expect(canvasPixelRatio(Number.NaN)).toBe(1);
  });
});
