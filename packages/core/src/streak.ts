import { z } from "zod";
import {
  DAYS_PER_WEEK,
  MS_PER_DAY,
  STREAK_GRACE_WEEKS,
  UTC_WEEK_EPOCH_OFFSET_DAYS,
} from "./constants";
import { epochMillisecondsSchema } from "./types";

export const computeStreakArgsSchema = z.tuple([
  z.array(epochMillisecondsSchema),
  epochMillisecondsSchema,
]);

export interface ComputeStreakResult {
  current: number;
  best: number;
  currentWeekStart: number;
  activeWeeks: number[];
  reasons: string[];
}

function utcWeekIndex(timestampMs: number): number {
  const dayNumber = Math.floor(timestampMs / MS_PER_DAY);
  return Math.floor((dayNumber + UTC_WEEK_EPOCH_OFFSET_DAYS) / DAYS_PER_WEEK);
}

function utcWeekStartMs(weekIndex: number): number {
  return (weekIndex * DAYS_PER_WEEK - UTC_WEEK_EPOCH_OFFSET_DAYS) * MS_PER_DAY;
}

/**
 * Compute the current and best weekly contribution streaks using Monday-start
 * UTC weeks. Inputs are epoch milliseconds; events after `today` are ignored
 * and multiple events in one UTC week count once. The current streak stays
 * alive during the in-progress current UTC week when the previous week was
 * active, and resets only after a full week with no activity.
 *
 * `activeWeeks` is the sorted list of distinct UTC Monday midnight timestamps
 * that contain at least one counted event.
 *
 * @example
 * computeStreak([1_700_000_000_000], 1_700_000_000_000).current === 1;
 */
export function computeStreak(eventDates: number[], today: number): ComputeStreakResult {
  const [parsedEvents, parsedToday] = computeStreakArgsSchema.parse([eventDates, today]);

  const weekIndexes = new Set<number>();
  let ignoredFuture = 0;

  for (const eventDate of parsedEvents) {
    if (eventDate > parsedToday) {
      ignoredFuture += 1;
      continue;
    }
    weekIndexes.add(utcWeekIndex(eventDate));
  }

  const sortedWeeks = [...weekIndexes].sort((left, right) => left - right);

  let best = 0;
  let run = 0;
  let previousWeek: number | undefined;
  for (const week of sortedWeeks) {
    if (previousWeek !== undefined && week === previousWeek + 1) {
      run += 1;
    } else {
      run = 1;
    }
    if (run > best) {
      best = run;
    }
    previousWeek = week;
  }

  const currentWeek = utcWeekIndex(parsedToday);
  let anchorWeek: number | undefined;
  if (weekIndexes.has(currentWeek)) {
    anchorWeek = currentWeek;
  } else {
    const previousWeek = currentWeek - STREAK_GRACE_WEEKS;
    if (weekIndexes.has(previousWeek)) {
      anchorWeek = previousWeek;
    }
  }

  let current = 0;
  if (anchorWeek !== undefined) {
    let cursor = anchorWeek;
    while (weekIndexes.has(cursor)) {
      current += 1;
      cursor -= 1;
    }
  }

  const reasons: string[] = [];
  if (current > 0) {
    if (weekIndexes.has(currentWeek)) {
      reasons.push(`Current streak: ${current} active UTC week(s), including the current week.`);
    } else {
      reasons.push(
        `Current streak: ${current} active UTC week(s); still alive during the current UTC week because the previous week was active.`,
      );
    }
  } else {
    reasons.push(
      "Current streak: 0; no activity in the current UTC week or the previous UTC week.",
    );
  }
  reasons.push(
    `Best streak: ${best} active UTC week(s) across ${sortedWeeks.length} active week(s).`,
  );
  if (ignoredFuture > 0) {
    reasons.push(`Ignored ${ignoredFuture} event(s) dated after today.`);
  }

  return {
    current,
    best,
    currentWeekStart: utcWeekStartMs(currentWeek),
    activeWeeks: sortedWeeks.map(utcWeekStartMs),
    reasons,
  };
}
