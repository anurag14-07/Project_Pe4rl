import { RATING_MAX, RATING_MIN, RATING_STEP } from "@osquest/core";
import { z } from "zod";

export const REPOS_PAGE_SIZE = 24;
export const ISSUES_PAGE_SIZE = 30;

export type SearchParamsInput = Readonly<Record<string, string | string[] | undefined>>;

function firstValue(input: SearchParamsInput, key: string): string | undefined {
  const value = input[key];
  if (Array.isArray(value)) return value[0];
  return value;
}

function recordOf(input: SearchParamsInput): Record<string, string> {
  const record: Record<string, string> = {};
  for (const key of Object.keys(input)) {
    const value = firstValue(input, key);
    if (value !== undefined) record[key] = value;
  }
  return record;
}

const optionalText = (max: number) => z.string().trim().min(1).max(max).optional().catch(undefined);

const optionalInt = (min: number, max: number) =>
  z.coerce.number().int().min(min).max(max).optional().catch(undefined);

const optionalRating = () =>
  z.coerce
    .number()
    .int()
    .min(RATING_MIN)
    .max(RATING_MAX)
    .refine((value) => value % RATING_STEP === 0, {
      message: `Rating must be a multiple of ${RATING_STEP}`,
    })
    .optional()
    .catch(undefined);

const optionalCursor = z.string().trim().min(1).max(4096).optional().catch(undefined);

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

export const issuesExplorerParamsSchema = z
  .object({
    difficulty: z.enum(["easy", "medium", "hard"]).optional().catch(undefined),
    language: optionalText(100),
    label: optionalText(100),
    minRating: optionalRating(),
    maxRating: optionalRating(),
    cursor: optionalCursor,
  })
  .refine(
    (value) =>
      value.minRating === undefined ||
      value.maxRating === undefined ||
      value.minRating <= value.maxRating,
    { message: "minRating must be <= maxRating" },
  );
export type IssuesExplorerParams = z.infer<typeof issuesExplorerParamsSchema>;

export const repoIssuesParamsSchema = z.object({
  difficulty: z.enum(["easy", "medium", "hard"]).optional().catch(undefined),
  label: optionalText(100),
  sort: z.enum(["updated", "newest", "discussed"]).catch("updated").default("updated"),
  cursor: optionalCursor,
});
export type RepoIssuesParams = z.infer<typeof repoIssuesParamsSchema>;

export function parseRepoCatalogParams(input: SearchParamsInput): RepoCatalogParams {
  return repoCatalogParamsSchema.parse(recordOf(input));
}

export function parseIssuesExplorerParams(input: SearchParamsInput): IssuesExplorerParams {
  const parsed = issuesExplorerParamsSchema.safeParse(recordOf(input));
  if (parsed.success) return parsed.data;
  // e.g. minRating > maxRating: drop the filters rather than failing the page.
  return { difficulty: undefined, language: undefined, label: undefined, cursor: undefined };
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
