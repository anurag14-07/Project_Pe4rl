import { createHash } from "node:crypto";

/** Deterministic UUIDs for the fake development seed (shared by seed/unseed). */
export function seededUuid(key: string): string {
  const hex = createHash("sha256").update(`osquest-seed:${key}`).digest("hex").slice(0, 32);
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `4${hex.slice(13, 16)}`,
    `8${hex.slice(17, 20)}`,
    hex.slice(20, 32),
  ].join("-");
}
