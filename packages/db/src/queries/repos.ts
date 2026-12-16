import { and, eq, lt, or, type SQL, sql } from "drizzle-orm";
import { z } from "zod";
import type { Database } from "../client";
import { repos } from "../schema";
import { decodeCursor, encodeCursor, parseInput, UUID_REGEX } from "./cursor";

export interface Page<T> {
  readonly items: T[];
  readonly nextCursor: string | null;
}

export interface RepoListItem {
  readonly id: string;
  readonly githubId: string;
  readonly nodeId: string;
  readonly owner: string;
  readonly name: string;
  readonly fullName: string;
  readonly description: string | null;
  readonly summary: string | null;
  readonly primaryLanguage: string | null;
  readonly topics: string[];
  readonly licenseSpdx: string | null;
  readonly stars: number;
  readonly forks: number;
  readonly openIssuesCount: number;
  readonly pushedAt: Date | null;
  readonly githubCreatedAt: Date | null;
  readonly defaultBranch: string;
  readonly isArchived: boolean;
  readonly isFork: boolean;
  readonly status: "listed" | "hidden" | "removed";
  readonly listedAt: Date | null;
  readonly lastSyncedAt: Date | null;
  readonly trendingScore: string;
}

const listReposSchema = z.object({
  status: z.enum(["listed", "hidden", "removed"]).default("listed"),
  language: z.string().trim().min(1).max(100).optional(),
  topic: z.string().trim().min(1).max(100).optional(),
  search: z.string().trim().min(1).max(200).optional(),
  cursor: z.string().trim().min(1).optional(),
  limit: z.number().int().min(1).max(50).default(20),
});

export type ListReposInput = z.input<typeof listReposSchema>;

const repoCursorSchema = z.object({
  v: z.string().regex(/^-?\d+(\.\d+)?$/),
  i: z.string().regex(UUID_REGEX),
});

/**
 * Catalog query. Ordered by (status, trending_score DESC, id DESC) so it is
 * served by repos_status_trending_idx. Keyset cursor = last row's
 * (trending_score, id), base64url-encoded.
 */
export async function listRepos(
  db: Database,
  input: ListReposInput = {},
): Promise<Page<RepoListItem>> {
  const filters = parseInput(listReposSchema, input);
  const conditions: SQL[] = [eq(repos.status, filters.status)];

  if (filters.language !== undefined) {
    conditions.push(eq(repos.primaryLanguage, filters.language));
  }
  if (filters.topic !== undefined) {
    conditions.push(sql`${repos.topics} @> ARRAY[${filters.topic}]::text[]`);
  }
  if (filters.search !== undefined) {
    conditions.push(
      sql`${repos.searchVector} @@ websearch_to_tsquery('english', ${filters.search})`,
    );
  }
  if (filters.cursor !== undefined) {
    const cursor = decodeCursor(filters.cursor, repoCursorSchema);
    const cursorCondition = or(
      lt(repos.trendingScore, cursor.v),
      and(eq(repos.trendingScore, cursor.v), lt(repos.id, cursor.i)),
    );
    if (cursorCondition !== undefined) {
      conditions.push(cursorCondition);
    }
  }

  const rows = await db
    .select()
    .from(repos)
    .where(and(...conditions))
    // DESC NULLS LAST matches the column order of repos_status_trending_idx
    // (Drizzle's index `.desc()` helper emits NULLS LAST; plain `desc()` in
    // ORDER BY would mean NULLS FIRST and force a sort). Both columns are NOT NULL.
    .orderBy(sql`${repos.trendingScore} desc nulls last`, sql`${repos.id} desc nulls last`)
    .limit(filters.limit + 1);

  const hasMore = rows.length > filters.limit;
  const pageRows = hasMore ? rows.slice(0, filters.limit) : rows;
  const items: RepoListItem[] = pageRows.map((row) => ({
    id: row.id,
    githubId: row.githubId.toString(),
    nodeId: row.nodeId,
    owner: row.owner,
    name: row.name,
    fullName: row.fullName,
    description: row.description,
    summary: row.summary,
    primaryLanguage: row.primaryLanguage,
    topics: row.topics,
    licenseSpdx: row.licenseSpdx,
    stars: row.stars,
    forks: row.forks,
    openIssuesCount: row.openIssuesCount,
    pushedAt: row.pushedAt,
    githubCreatedAt: row.githubCreatedAt,
    defaultBranch: row.defaultBranch,
    isArchived: row.isArchived,
    isFork: row.isFork,
    status: row.status,
    listedAt: row.listedAt,
    lastSyncedAt: row.lastSyncedAt,
    trendingScore: row.trendingScore,
  }));

  const last = pageRows[pageRows.length - 1];
  return {
    items,
    nextCursor:
      hasMore && last !== undefined ? encodeCursor({ v: last.trendingScore, i: last.id }) : null,
  };
}
