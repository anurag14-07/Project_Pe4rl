/**
 * Pure geometry for the home hero's cursor-reactive network background.
 *
 * Deterministic (seeded) and free of DOM/canvas access so it can be unit
 * tested. Each point has a home position and springy offset; the pointer
 * pushes nearby points outward with a slight tangential swirl, and the net
 * pulls them back home when the pointer leaves.
 */

export interface NetPointer {
  /** Normalized position 0..1 within the stage. */
  readonly x: number;
  readonly y: number;
  readonly active: boolean;
}

export interface NetPoint {
  readonly id: number;
  /** Rest position in stage pixels. */
  readonly hx: number;
  readonly hy: number;
  readonly x: number;
  readonly y: number;
  readonly vx: number;
  readonly vy: number;
  readonly radius: number;
  readonly phase: number;
}

export interface NetField {
  readonly width: number;
  readonly height: number;
  readonly timeMs: number;
  readonly points: readonly NetPoint[];
}

export interface CreateNetFieldInput {
  readonly width: number;
  readonly height: number;
  readonly count?: number;
  readonly seed?: number;
}

export interface StepNetFieldInput {
  readonly pointer: NetPointer | null;
  readonly dtMs: number;
  readonly reducedMotion?: boolean;
}

export interface NetCardOffset {
  /** Pixels to translate horizontally. */
  readonly dx: number;
  /** Pixels to translate vertically. */
  readonly dy: number;
  /** Degrees of rotation. */
  readonly rotate: number;
}

/** Fixed card slots as normalized positions around the hero. */
export const NET_CARD_SLOTS = [
  { x: 0.1, y: 0.24 },
  { x: 0.88, y: 0.2 },
  { x: 0.12, y: 0.78 },
  { x: 0.86, y: 0.8 },
  { x: 0.52, y: 0.13 },
  { x: 0.5, y: 0.88 },
] as const;

const DEFAULT_COUNT = 44;
const DEFAULT_SEED = 20_261_221;
const MIN_COUNT = 4;
const MAX_COUNT = 160;
const MAX_DPR = 2;
const EDGE_DISTANCE = 150;
const MAX_DT_MS = 50;
const FRAME_MS = 16.6667;
const POINTER_INFLUENCE = 230;
const POINTER_FORCE = 0.16;
const SPRING = 0.008;
const DRAG = 0.9;
const DRIFT_X = 7;
const DRIFT_Y = 5;
const CARD_FORCE_SCALE = 1.25;
const CARD_MAX_DX = 26;
const CARD_MAX_DY = 20;
const CARD_MAX_ROTATE = 3;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** Small deterministic PRNG (mulberry32) so seeded nets are reproducible. */
function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/** Build a deterministic field of resting nodes spread across the stage. */
export function createNetField(input: CreateNetFieldInput): NetField {
  const width = Math.max(1, Number.isFinite(input.width) ? input.width : 1);
  const height = Math.max(1, Number.isFinite(input.height) ? input.height : 1);
  const count = clamp(
    Math.round(Number.isFinite(input.count) ? (input.count as number) : DEFAULT_COUNT),
    MIN_COUNT,
    MAX_COUNT,
  );
  const seed = Number.isFinite(input.seed) ? (input.seed as number) : DEFAULT_SEED;
  const random = seededRandom(Math.trunc(seed));
  const points: NetPoint[] = [];
  for (let index = 0; index < count; index += 1) {
    const hx = random() * width;
    const hy = random() * height;
    points.push({
      id: index,
      hx,
      hy,
      x: hx,
      y: hy,
      vx: 0,
      vy: 0,
      radius: 1.2 + random() * 1.7,
      phase: random() * Math.PI * 2,
    });
  }
  return { width, height, timeMs: 0, points };
}

/** Advance the field one frame. Pure: returns a new field, never mutates. */
export function stepNetField(field: NetField, input: StepNetFieldInput): NetField {
  if (input.reducedMotion === true) return field;
  const dt = clamp(Number.isFinite(input.dtMs) ? input.dtMs : 0, 0, MAX_DT_MS);
  if (dt <= 0) return field;

  const factor = dt / FRAME_MS;
  const drag = DRAG ** factor;
  const width = field.width;
  const height = field.height;
  const pointer = input.pointer;
  const pointerActive = pointer?.active === true;
  const pointerX = pointerActive && pointer !== null ? pointer.x * width : 0;
  const pointerY = pointerActive && pointer !== null ? pointer.y * height : 0;
  const influence = Math.min(POINTER_INFLUENCE, Math.max(80, Math.max(width, height) * 0.3));
  const timeMs = field.timeMs + dt;

  const points = field.points.map((point) => {
    // Gentle idle drift around each node's resting position.
    const targetX = point.hx + Math.cos(field.timeMs * 0.00045 + point.phase) * DRIFT_X;
    const targetY = point.hy + Math.sin(field.timeMs * 0.00038 + point.phase * 1.3) * DRIFT_Y;
    let ax = (targetX - point.x) * SPRING;
    let ay = (targetY - point.y) * SPRING;

    if (pointerActive) {
      const dx = point.x - pointerX;
      const dy = point.y - pointerY;
      const dist = Math.hypot(dx, dy);
      if (dist > 0.5 && dist < influence) {
        const strength = (1 - dist / influence) * POINTER_FORCE;
        const nx = dx / dist;
        const ny = dy / dist;
        // Push outward with a tangential swirl so the mesh curls.
        ax += (nx * 0.8 - ny * 0.45) * strength;
        ay += (ny * 0.8 + nx * 0.45) * strength;
      }
    }

    const vx = (point.vx + ax * factor) * drag;
    const vy = (point.vy + ay * factor) * drag;
    const x = clamp(point.x + vx * factor, -40, width + 40);
    const y = clamp(point.y + vy * factor, -40, height + 40);
    return { ...point, x, y, vx, vy };
  });

  return { ...field, timeMs, points };
}

/** Pairs of points within `maxDistance` pixels, for drawing net edges. */
export function netEdges(
  field: NetField,
  maxDistance: number = EDGE_DISTANCE,
): readonly (readonly [number, number])[] {
  const limit = Math.max(0, maxDistance);
  const limitSq = limit * limit;
  const edges: (readonly [number, number])[] = [];
  const points = field.points;
  for (let a = 0; a < points.length; a += 1) {
    const first = points[a];
    if (first === undefined) continue;
    for (let b = a + 1; b < points.length; b += 1) {
      const second = points[b];
      if (second === undefined) continue;
      const dx = first.x - second.x;
      const dy = first.y - second.y;
      if (dx * dx + dy * dy <= limitSq) edges.push([a, b]);
    }
  }
  return edges;
}

/**
 * Card motion derived from how much the nearby net nodes have been displaced
 * from their resting positions. Cards follow the same push/swirl as the mesh.
 */
export function netCardOffsets(field: NetField, cardCount: number): readonly NetCardOffset[] {
  const count = Math.max(0, Math.trunc(cardCount));
  const offsets: NetCardOffset[] = [];
  if (count === 0) return offsets;
  const width = Math.max(1, field.width);
  const height = Math.max(1, field.height);
  for (let index = 0; index < count; index += 1) {
    const slot = NET_CARD_SLOTS[index % NET_CARD_SLOTS.length] ?? NET_CARD_SLOTS[0];
    let sumX = 0;
    let sumY = 0;
    let weight = 0;
    for (const point of field.points) {
      const nx = point.hx / width;
      const ny = point.hy / height;
      const distance = Math.hypot(nx - slot.x, ny - slot.y) + 0.08;
      const w = 1 / (distance * distance);
      sumX += (point.x - point.hx) * w;
      sumY += (point.y - point.hy) * w;
      weight += w;
    }
    const dx = weight > 0 ? sumX / weight : 0;
    const dy = weight > 0 ? sumY / weight : 0;
    offsets.push({
      dx: clamp(dx * CARD_FORCE_SCALE, -CARD_MAX_DX, CARD_MAX_DX),
      dy: clamp(dy * CARD_FORCE_SCALE, -CARD_MAX_DY, CARD_MAX_DY),
      rotate: clamp(dx * 0.12, -CARD_MAX_ROTATE, CARD_MAX_ROTATE),
    });
  }
  return offsets;
}

export interface PointerRectInput {
  readonly clientX: number;
  readonly clientY: number;
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

/** Convert viewport pointer coordinates into a clamped normalized pointer. */
export function pointerFromClient(input: PointerRectInput): NetPointer | null {
  if (
    !Number.isFinite(input.width) ||
    !Number.isFinite(input.height) ||
    input.width <= 0 ||
    input.height <= 0
  ) {
    return null;
  }
  if (!Number.isFinite(input.clientX) || !Number.isFinite(input.clientY)) return null;
  return {
    x: clamp((input.clientX - input.left) / input.width, 0, 1),
    y: clamp((input.clientY - input.top) / input.height, 0, 1),
    active: true,
  };
}

/** Canvas backing size capped at 2x DPR to stay within the home JS budget. */
export function canvasPixelRatio(devicePixelRatio: number | undefined): number {
  if (typeof devicePixelRatio !== "number" || !Number.isFinite(devicePixelRatio)) return 1;
  return clamp(devicePixelRatio, 1, MAX_DPR);
}
