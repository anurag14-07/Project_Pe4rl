import { createHash } from "node:crypto";

/** Inputs sent to the AI rater. `commentsCount` is intentionally absent. */
export interface AiRatingInput {
  readonly title: string;
  readonly bodyExcerpt: string | null;
  readonly labels: readonly string[];
  readonly repoFullName: string;
  readonly repoLanguage: string | null;
  readonly repoDescription: string | null;
}

export function sortedRatingLabels(labels: readonly string[]): string[] {
  return [...labels].sort();
}

/**
 * Content hash used to decide whether an AI rating is still current. Covers
 * title, body excerpt, sorted labels, repo full name and repo language.
 * Repo description is shown to the model but excluded from the hash; comment
 * count is neither sent nor hashed.
 */
export function aiRatingInputHash(input: AiRatingInput): string {
  const canonical = JSON.stringify({
    title: input.title,
    bodyExcerpt: input.bodyExcerpt ?? null,
    labels: sortedRatingLabels(input.labels),
    repoFullName: input.repoFullName,
    repoLanguage: input.repoLanguage ?? null,
  });
  return createHash("sha256").update(canonical).digest("hex");
}
