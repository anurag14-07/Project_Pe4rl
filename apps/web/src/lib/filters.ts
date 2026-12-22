import { RATING_RANGES, type RatingRangeKey } from "@osquest/core";
import { z } from "zod";

export const REPOS_PAGE_SIZE = 24;
export const ISSUES_PAGE_SIZE = 30;

export type SearchParamsInput = Readonly<Record<string, string | string[] | undefined>>;

export function firstValue(input: SearchParamsInput, key: string): string | undefined {
  const value = input[key];
  if (Array.isArray(value)) return value[0];
  return value;
}

export function recordOf(input: SearchParamsInput): Record<string, string> {
  const record: Record<string, string> = {};
  for (const key of Object.keys(input)) {
    const value = firstValue(input, key);
    if (value !== undefined) record[key] = value;
  }
  return record;
}

const optionalText = (max: number) => z.string().trim().min(1).max(max).optional().catch(undefined);

const optionalInt = (min: number, max: number) =>
  z
    .string()
    .trim()
    .regex(/^\d{1,12}$/)
    .transform((value) => Number(value))
    .refine((value) => Number.isSafeInteger(value) && value >= min && value <= max)
    .optional()
    .catch(undefined);

const optionalCursor = z.string().trim().min(1).max(4096).optional().catch(undefined);

const RATING_RANGE_KEYS = RATING_RANGES.map((range) => range.key) as [
  RatingRangeKey,
  ...RatingRangeKey[],
];
const ratingRangeSchema = z.enum(RATING_RANGE_KEYS);

const sortSchema = z.enum(["updated", "newest", "discussed", "rating"]);

export const repoCatalogParamsSchema = z.object({
  q: optionalText(200),
  language: optionalText(100),
  topic: optionalText(100),
  license: optionalText(100),
  minStars: optionalInt(0, 1_000_000),
  beginner: z
    .enum(["1"])
    .optional()
    .catch(undefined)
    .transform((value) => value === "1"),
  pushedWithinDays: optionalInt(1, 3650),
  sort: z.enum(["trending", "stars", "newest"]).catch("trending").default("trending"),
  cursor: optionalCursor,
});
export type RepoCatalogParams = z.infer<typeof repoCatalogParamsSchema>;

export const issuesExplorerParamsSchema = z.object({
  rating: ratingRangeSchema.optional().catch(undefined),
  language: optionalText(100),
  label: optionalText(100),
  sort: sortSchema.catch("updated").default("updated"),
  cursor: optionalCursor,
});
export type IssuesExplorerParams = z.infer<typeof issuesExplorerParamsSchema>;

export const repoIssuesParamsSchema = z.object({
  rating: ratingRangeSchema.optional().catch(undefined),
  label: optionalText(100),
  sort: sortSchema.catch("updated").default("updated"),
  cursor: optionalCursor,
});
export type RepoIssuesParams = z.infer<typeof repoIssuesParamsSchema>;

/** Maps a URL rating-band key to the inclusive DB bounds; empty when no band is selected. */
export function ratingRangeBounds(key: RatingRangeKey | undefined): {
  readonly minRating?: number;
  readonly maxRating?: number;
} {
  if (key === undefined) return {};
  const range = RATING_RANGES.find((candidate) => candidate.key === key);
  if (range === undefined) return {};
  return { minRating: range.min, maxRating: range.max };
}

export function parseRepoCatalogParams(input: SearchParamsInput): RepoCatalogParams {
  return repoCatalogParamsSchema.parse(recordOf(input));
}

export function parseIssuesExplorerParams(input: SearchParamsInput): IssuesExplorerParams {
  return issuesExplorerParamsSchema.parse(recordOf(input));
}

export function parseRepoIssuesParams(input: SearchParamsInput): RepoIssuesParams {
  return repoIssuesParamsSchema.parse(recordOf(input));
}

/** Builds a query string from current filter params, optionally replacing the cursor. */
export function buildQuery(
  params: Readonly<Record<string, string | number | boolean | undefined>>,
  cursor?: string | null,
): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === "" || value === false) continue;
    search.set(key, value === true ? "1" : String(value));
  }
  if (cursor !== undefined && cursor !== null && cursor !== "") {
    search.set("cursor", cursor);
  }
  const query = search.toString();
  return query.length > 0 ? `?${query}` : "";
}

export function pageHref(
  path: string,
  params: Readonly<Record<string, string | number | boolean | undefined>>,
  cursor: string | null,
): string {
  return `${path}${buildQuery(params, cursor)}`;
}

/**
 * Canonical `/projects` URL for parsed catalog parameters. Empty and default
 * values are omitted so equivalent filters share one shareable URL.
 */
export function repoCatalogHref(params: Partial<RepoCatalogParams>, path = "/projects"): string {
  return `${path}${buildQuery({
    q: params.q,
    language: params.language,
    topic: params.topic,
    license: params.license,
    minStars: params.minStars,
    beginner: params.beginner === true ? true : undefined,
    pushedWithinDays: params.pushedWithinDays,
    sort: params.sort !== undefined && params.sort !== "trending" ? params.sort : undefined,
    cursor: params.cursor,
  })}`;
}
