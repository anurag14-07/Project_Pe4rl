import { MAX_EQUIPPED_BADGES, TIERS, type TierProgress, tierFor } from "@osquest/core";
import { z } from "zod";
import type { SearchParamsInput } from "./filters";

/**
 * Pure web helpers for Part 09 gamification: leaderboard/query parsing,
 * exact ledger formatting, tier lookups, profile form parsing, activity
 * heatmap layout and notification mutation validation. No I/O here.
 */

export const LEADERBOARD_PAGE_SIZE = 20;
export const POINT_HISTORY_PAGE_SIZE = 20;
export const NOTIFICATION_TOAST_LIMIT = 5;

export const LEADERBOARD_PERIODS = ["all_time", "monthly", "language"] as const;
export type LeaderboardPeriod = (typeof LEADERBOARD_PERIODS)[number];

export const LEADERBOARD_PERIOD_LABELS: Readonly<Record<LeaderboardPeriod, string>> = Object.freeze(
  {
    all_time: "All-time",
    monthly: "This month",
    language: "By language",
  },
);

const MONTH_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/;

function firstValue(input: SearchParamsInput, key: string): string | undefined {
  const value = input[key];
  if (Array.isArray(value)) return value[0];
  return value ?? undefined;
}

function recordOf(input: SearchParamsInput): Record<string, string> {
  const record: Record<string, string> = {};
  for (const key of Object.keys(input)) {
    const value = firstValue(input, key);
    if (value !== undefined) record[key] = value;
  }
  return record;
}

/** Convert URLSearchParams (API routes) into the SearchParamsInput shape. */
export function searchParamsRecord(params: URLSearchParams): Record<string, string> {
  const record: Record<string, string> = {};
  for (const [key, value] of params.entries()) {
    if (!(key in record)) record[key] = value;
  }
  return record;
}

const leaderboardParamsSchema = z.object({
  period: z.enum(LEADERBOARD_PERIODS).catch("all_time").default("all_time"),
  month: z.string().trim().regex(MONTH_PATTERN).optional().catch(undefined),
  language: z.string().trim().min(1).max(64).optional().catch(undefined),
  cursor: z.string().trim().min(1).max(4096).optional().catch(undefined),
});

export interface LeaderboardParams {
  readonly period: LeaderboardPeriod;
  readonly month?: string;
  readonly language?: string;
  readonly cursor?: string;
}

/**
 * Parse and normalize leaderboard URL parameters. Unknown periods fall back to
 * all-time; month only applies to monthly, language only to language boards,
 * and an invalid cursor is dropped so the first page still renders.
 */
export function parseLeaderboardParams(input: SearchParamsInput): LeaderboardParams {
  const parsed = leaderboardParamsSchema.parse(recordOf(input));
  const period = parsed.period;
  if (period === "monthly") {
    return {
      period,
      ...(parsed.month !== undefined ? { month: parsed.month } : {}),
      ...(parsed.cursor !== undefined ? { cursor: parsed.cursor } : {}),
    };
  }
  if (period === "language") {
    return {
      period,
      ...(parsed.language !== undefined ? { language: parsed.language } : {}),
      ...(parsed.cursor !== undefined ? { cursor: parsed.cursor } : {}),
    };
  }
  return {
    period,
    ...(parsed.cursor !== undefined ? { cursor: parsed.cursor } : {}),
  };
}

/** Build a `/leaderboard` URL from normalized params (used by tabs and pagination). */
export function leaderboardHref(params: LeaderboardParams): string {
  const search = new URLSearchParams();
  if (params.period !== "all_time") search.set("period", params.period);
  if (params.period === "monthly" && params.month !== undefined) {
    search.set("month", params.month);
  }
  if (params.period === "language" && params.language !== undefined) {
    search.set("language", params.language);
  }
  if (params.cursor !== undefined && params.cursor.length > 0) {
    search.set("cursor", params.cursor);
  }
  const query = search.toString();
  return query.length > 0 ? `/leaderboard?${query}` : "/leaderboard";
}

/** Fields passed to `getLeaderboard` for a normalized URL state. */
export function leaderboardQueryInput(params: LeaderboardParams): {
  readonly period: LeaderboardPeriod;
  readonly month?: string;
  readonly language?: string;
  readonly cursor?: string;
  readonly limit: number;
} {
  return {
    period: params.period,
    ...(params.period === "monthly" && params.month !== undefined ? { month: params.month } : {}),
    ...(params.period === "language" && params.language !== undefined
      ? { language: params.language }
      : {}),
    ...(params.cursor !== undefined ? { cursor: params.cursor } : {}),
    limit: LEADERBOARD_PAGE_SIZE,
  };
}

/** Page params object suitable for `Pagination`/`pageHref`. */
export function leaderboardPageParams(params: LeaderboardParams): Readonly<Record<string, string>> {
  return {
    ...(params.period !== "all_time" ? { period: params.period } : {}),
    ...(params.period === "monthly" && params.month !== undefined ? { month: params.month } : {}),
    ...(params.period === "language" && params.language !== undefined
      ? { language: params.language }
      : {}),
  };
}

/**
 * Format an exact ledger bigint string/number with grouping. Falls back to the
 * original text instead of throwing so corrupt values never crash a page.
 */
export function formatPoints(value: string | number | bigint): string {
  try {
    const parsed = typeof value === "bigint" ? value : BigInt(value);
    return new Intl.NumberFormat("en-US").format(parsed);
  } catch {
    return String(value);
  }
}

/** Format a signed ledger delta: `+120`, `-120` or `0`. */
export function formatSignedPoints(value: number | bigint): string {
  const parsed = typeof value === "bigint" ? value : BigInt(value);
  if (parsed > 0n) return `+${formatPoints(parsed)}`;
  return formatPoints(parsed);
}

const TOP_TIER_POINTS = TIERS[TIERS.length - 1]?.minPoints ?? 0;

/**
 * Safe tier lookup for bigint-string totals. Huge totals clamp to the top
 * tier threshold (never losing precision), negatives clamp through `tierFor`.
 */
export function tierForPoints(points: string | number | bigint): TierProgress {
  let numeric: number;
  try {
    const value = typeof points === "bigint" ? points : BigInt(points);
    if (value >= BigInt(TOP_TIER_POINTS)) {
      numeric = TOP_TIER_POINTS;
    } else if (value <= 0n) {
      numeric = 0;
    } else {
      numeric = Number(value);
    }
  } catch {
    numeric = 0;
  }
  return tierFor(numeric);
}

/** Turn a catalog `assetRef` like `decorations/x.svg` into a public URL. */
export function decorationAssetUrl(assetRef: string): string {
  const trimmed = assetRef.trim();
  if (trimmed.length === 0) return "/decorations/missing.svg";
  if (trimmed.startsWith("/")) return trimmed;
  if (trimmed.startsWith("decorations/")) return `/${trimmed}`;
  return `/decorations/${trimmed}`;
}

export const LEDGER_REASON_LABELS = Object.freeze({
  merged_pr: "Merged PR",
  revert: "Reversal",
  bonus: "Bonus",
  adjustment: "Adjustment",
});

export function ledgerReasonLabel(reason: string): string {
  return (LEDGER_REASON_LABELS as Readonly<Record<string, string>>)[reason] ?? reason;
}

// ---------------------------------------------------------------------------
// Profile settings form parsing and messages
// ---------------------------------------------------------------------------

export const PROFILE_SETTINGS_ERROR_CODES = [
  "invalid_form",
  "too_many_badges",
  "not_owned",
  "not_found",
  "unauthenticated",
  "banned",
] as const;
export type ProfileSettingsErrorCode = (typeof PROFILE_SETTINGS_ERROR_CODES)[number];

const PROFILE_SETTINGS_ERROR_MESSAGES: Readonly<Record<ProfileSettingsErrorCode, string>> =
  Object.freeze({
    invalid_form: "That profile settings update was not valid. Check the fields and try again.",
    too_many_badges: `You can equip at most ${MAX_EQUIPPED_BADGES} badges.`,
    not_owned: "One of those decorations is not available on this account.",
    not_found: "Your account could not be found.",
    unauthenticated: "Sign in with GitHub to edit your profile settings.",
    banned: "Profile settings are unavailable for this account.",
  });

export function profileSettingsErrorMessage(value: unknown): string | null {
  if (typeof value !== "string") return null;
  return (PROFILE_SETTINGS_ERROR_CODES as readonly string[]).includes(value)
    ? PROFILE_SETTINGS_ERROR_MESSAGES[value as ProfileSettingsErrorCode]
    : "That profile settings update could not be saved.";
}

export interface ProfileSettingsSearchParams {
  readonly saved: boolean;
  readonly error?: string;
}

/** Parse the settings page `?saved=1` / `?error=<code>` query parameters. */
export function parseProfileSettingsFormSearchParams(
  input: SearchParamsInput,
): ProfileSettingsSearchParams {
  const record = recordOf(input);
  const saved = record.saved === "1" || record.saved === "true";
  const rawError = record.error?.trim();
  const error =
    rawError !== undefined && rawError.length > 0 && rawError.length <= 64 ? rawError : undefined;
  return { saved, ...(error !== undefined ? { error } : {}) };
}

const profileSettingsDataSchema = z
  .object({
    profilePublic: z.boolean(),
    emailNotifications: z.boolean(),
    frameKey: z.string().trim().min(1).max(100).nullable(),
    badgeKeys: z
      .array(z.string().trim().min(1).max(100))
      .max(MAX_EQUIPPED_BADGES)
      .refine((keys) => new Set(keys).size === keys.length, "duplicate badge keys"),
  })
  .strict();

export interface ProfileSettingsFormData {
  readonly profilePublic: boolean;
  readonly emailNotifications: boolean;
  readonly frameKey: string | null;
  readonly badgeKeys: readonly string[];
}

export type ParseProfileSettingsFormResult =
  | { readonly ok: true; readonly data: ProfileSettingsFormData }
  | { readonly ok: false; readonly error: "invalid_form" | "too_many_badges" };

function checkboxChecked(formData: FormData, name: string): boolean {
  const value = formData.get(name);
  return value === "on" || value === "true" || value === "1";
}

/**
 * Parse the native profile settings form. Checkbox absence means false; an
 * empty frame select means "no frame"; badge keys keep submission order.
 * Unowned keys are validated by the database helper so ownership always wins.
 */
export function parseProfileSettingsForm(formData: FormData): ParseProfileSettingsFormResult {
  const rawFrame = formData.get("frameKey");
  const frameText = typeof rawFrame === "string" ? rawFrame.trim() : "";
  const rawBadges = formData.getAll("badgeKeys");
  if (rawBadges.length > MAX_EQUIPPED_BADGES) {
    return { ok: false, error: "too_many_badges" };
  }
  const badgeKeys: string[] = [];
  for (const entry of rawBadges) {
    if (typeof entry !== "string") return { ok: false, error: "invalid_form" };
    const trimmed = entry.trim();
    if (trimmed.length === 0) continue;
    badgeKeys.push(trimmed);
  }
  if (badgeKeys.length > MAX_EQUIPPED_BADGES) {
    return { ok: false, error: "too_many_badges" };
  }
  const parsed = profileSettingsDataSchema.safeParse({
    profilePublic: checkboxChecked(formData, "profilePublic"),
    emailNotifications: checkboxChecked(formData, "emailNotifications"),
    frameKey: frameText.length === 0 ? null : frameText,
    badgeKeys,
  });
  if (!parsed.success) return { ok: false, error: "invalid_form" };
  return { ok: true, data: parsed.data };
}

// ---------------------------------------------------------------------------
// Notification mutation payloads
// ---------------------------------------------------------------------------

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const notificationMutationSchema = z.discriminatedUnion("action", [
  z
    .object({
      action: z.literal("read"),
      id: z.string().regex(UUID_PATTERN, "must be a UUID"),
    })
    .strict(),
  z.object({ action: z.literal("read_all") }).strict(),
]);

export type NotificationMutation =
  { readonly action: "read"; readonly id: string } | { readonly action: "read_all" };

export type ParseNotificationMutationResult =
  | { readonly ok: true; readonly data: NotificationMutation }
  | { readonly ok: false; readonly fields: readonly string[] };

export function parseNotificationMutation(input: unknown): ParseNotificationMutationResult {
  const parsed = notificationMutationSchema.safeParse(input);
  if (!parsed.success) {
    const fields = [
      ...new Set(parsed.error.issues.map((issue) => issue.path.join(".") || "(root)")),
    ];
    return { ok: false, fields };
  }
  return { ok: true, data: parsed.data };
}

/** Lightweight in-app notification shape returned by the notifications API. */
export interface NotificationView {
  readonly id: string;
  readonly kind: "points_awarded" | "decoration_unlocked";
  readonly title: string;
  readonly body: string;
  readonly href: string | null;
  readonly createdAt: string;
}

/**
 * Only same-origin relative paths are rendered as notification links. Absolute
 * URLs, protocol-relative paths, backslashes and control characters are
 * rejected so stored hints can never become an open redirect.
 */
export function safeNotificationHref(value: unknown): string | null {
  if (typeof value !== "string") return null;
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code < 0x20 || code === 0x7f) return null;
  }
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > 512) return null;
  if (!trimmed.startsWith("/") || trimmed.startsWith("//")) return null;
  if (trimmed.includes("\\")) return null;
  return trimmed;
}

// ---------------------------------------------------------------------------
// Activity heatmap (last 12 months, UTC, Monday-first columns)
// ---------------------------------------------------------------------------

const DAY_MS = 86_400_000;
export const HEATMAP_DAYS = 365;

export interface ActivityInputDay {
  readonly day: string;
  readonly count: number;
}

export interface HeatmapCell {
  readonly day: string;
  readonly count: number;
  /** 0 = no activity, 1..4 = relative intensity. */
  readonly level: 0 | 1 | 2 | 3 | 4;
  readonly inRange: boolean;
}

export interface HeatmapWeek {
  readonly weekStart: string;
  /** Monday..Sunday cells; cells outside the 12-month window are inRange false. */
  readonly cells: readonly HeatmapCell[];
}

export interface ActivityHeatmap {
  readonly weeks: readonly HeatmapWeek[];
  readonly startDay: string;
  readonly endDay: string;
  readonly maxCount: number;
  readonly totalMergedPrs: number;
}

function utcDayString(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

function parseDayMs(day: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  const ms = Date.parse(`${day}T00:00:00.000Z`);
  return Number.isFinite(ms) && utcDayString(ms) === day ? ms : null;
}

function levelForCount(count: number, maxCount: number): 0 | 1 | 2 | 3 | 4 {
  if (count <= 0 || maxCount <= 0) return 0;
  const ratio = count / maxCount;
  if (ratio <= 0.25) return 1;
  if (ratio <= 0.5) return 2;
  if (ratio <= 0.75) return 3;
  return 4;
}

/**
 * Lay out the last 365 UTC days (including today) into Monday-first weeks for
 * the profile activity SVG. Invalid future/out-of-window day strings are
 * ignored and duplicate days sum deterministically.
 */
export function buildActivityHeatmap(
  activity: readonly ActivityInputDay[],
  now: Date,
): ActivityHeatmap {
  const endMs = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const startMs = endMs - (HEATMAP_DAYS - 1) * DAY_MS;
  const endDay = utcDayString(endMs);
  const startDay = utcDayString(startMs);

  const counts = new Map<string, number>();
  for (const entry of activity) {
    const dayMs = parseDayMs(entry.day);
    if (dayMs === null || dayMs < startMs || dayMs > endMs) continue;
    if (!Number.isFinite(entry.count) || entry.count <= 0) continue;
    const count = Math.trunc(entry.count);
    counts.set(entry.day, (counts.get(entry.day) ?? 0) + count);
  }

  let maxCount = 0;
  let totalMergedPrs = 0;
  for (const count of counts.values()) {
    if (count > maxCount) maxCount = count;
    totalMergedPrs += count;
  }

  // Monday = 0 .. Sunday = 6 (1970-01-01 was Thursday, so +3 mod 7).
  const startWeekday = new Date(startMs).getUTCDay();
  const mondayOffset = (startWeekday + 6) % 7;
  const gridStartMs = startMs - mondayOffset * DAY_MS;

  const weeks: HeatmapWeek[] = [];
  for (let weekStartMs = gridStartMs; weekStartMs <= endMs; weekStartMs += 7 * DAY_MS) {
    const cells: HeatmapCell[] = [];
    for (let index = 0; index < 7; index += 1) {
      const dayMs = weekStartMs + index * DAY_MS;
      const day = utcDayString(dayMs);
      const inRange = dayMs >= startMs && dayMs <= endMs;
      const count = inRange ? (counts.get(day) ?? 0) : 0;
      cells.push({
        day,
        count,
        level: inRange ? levelForCount(count, maxCount) : 0,
        inRange,
      });
    }
    weeks.push({ weekStart: utcDayString(weekStartMs), cells });
  }

  return { weeks, startDay, endDay, maxCount, totalMergedPrs };
}
