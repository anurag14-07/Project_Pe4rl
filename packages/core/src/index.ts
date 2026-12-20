/**
 * Pure business logic for OSQuest: issue ratings, points, reversals, trending
 * scores, claim gating, milestones, anti-abuse detection and weekly streaks.
 * No I/O, no network, no database and no imports from other workspace packages.
 */
export const PACKAGE_NAME = "@osquest/core";

export * from "./antiabuse";
export * from "./claims";
export * from "./constants";
export * from "./decorations";
export * from "./difficulty";
export * from "./emails";
export * from "./milestones";
export * from "./observability";
export * from "./points";
export * from "./publication";
export * from "./qualification";
export * from "./reversal";
export * from "./streak";
export * from "./submissions";
export * from "./tiers";
export * from "./trending";
export * from "./types";
