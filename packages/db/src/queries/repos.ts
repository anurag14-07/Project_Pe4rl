import { and, eq, gte, lt, or, type SQL, sql } from "drizzle-orm";
import { z } from "zod";
import type { Database } from "../client";
import { repos } from "../schema";
import { decodeCursor, encodeCursor, InvalidCursorError, parseInput, UUID_REGEX } from "./cursor";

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
  readonly beginnerIssueCount: number;
}

export type RepoSort = "trending" | "stars" | "newest";

const listReposSchema = z.object({
  language: z.string().trim().min(1).max(100).optional(),
  topic: z.string().trim().min(1).max(100).optional(),
  license: z.string().trim().min(1).max(100).optional(),
  minStars: z.number().int().min(0).max(1_000_000).optional(),
  hasBeginnerIssues: z.boolean().default(false),
  pushedWithinDays: z.number().int().min(1).max(3650).optional(),
  sort: z.enum(["trending", "stars", "newest"]).default("trending"),
  search: z.string().trim().min(1).max(200).optional(),
  cursor: z.string().trim().min(1).optional(),
  limit: z.number().int().min(1).max(50).default(20),
});

export type ListReposInput = z.input<typeof listReposSchema>;

const repoCursorSchema = z.object({
  v: z
    .string()
    .regex(/^-?\d+(\.\d+)?$/)
    .optional(),
  s: z
    .string()
    .regex(/^\d+$/)
    .transform((value) => Number.parseInt(value, 10))
    .optional(),
  l: z.string().optional(),
  i: z.string().regex(UUID_REGEX),
});

const beginnerIssuesExist = sql`EXISTS (
  SELECT 1 FROM issues bi
  WHERE bi.repo_id = ${sql.raw('"repos"."id"')} AND bi.state = 'open'
    AND EXISTS (SELECT 1 FROM unnest(bi.labels) AS lab WHERE lower(lab) = 'good first issue')
)`;

/**
 * Public catalog query. Only repositories that are both approved in review and
 * listed for publication are exposed. Ordered by (status, trending_score DESC,
 * id DESC) so it is served by repos_review_status_trending_idx. Keyset cursor =
 * last row's (trending_score, id), base64url-encoded.
 */
export async function listRepos(
  db: Database,
  input: ListReposInput = {},
): Promise<Page<RepoListItem>> {
  const filters = parseInput(listReposSchema, input);
  const conditions: SQL[] = [eq(repos.status, "listed"), eq(repos.reviewState, "approved")];

  if (filters.language !== undefined) {
    conditions.push(eq(repos.primaryLanguage, filters.language));
  }
  if (filters.topic !== undefined) {
    conditions.push(sql`${repos.topics} @> ARRAY[${filters.topic}]::text[]`);
  }
  if (filters.license !== undefined) {
    conditions.push(eq(repos.licenseSpdx, filters.license));
  }
  if (filters.minStars !== undefined) {
    conditions.push(gte(repos.stars, filters.minStars));
  }
  if (filters.hasBeginnerIssues) {
    conditions.push(beginnerIssuesExist);
  }
  if (filters.pushedWithinDays !== undefined) {
    conditions.push(
      sql`${repos.pushedAt} >= now() - ${filters.pushedWithinDays} * interval '1 day'`,
    );
  }
  if (filters.search !== undefined) {
    conditions.push(
      sql`${repos.searchVector} @@ websearch_to_tsquery('english', ${filters.search})`,
    );
  }

  let cursorCondition: SQL | undefined;
  let orderBy: SQL[];
  if (filters.sort === "stars") {
    orderBy = [sql`${repos.stars} desc nulls last`, sql`${repos.id} desc nulls last`];
    if (filters.cursor !== undefined) {
      const cursor = decodeCursor(filters.cursor, repoCursorSchema);
      if (cursor.s === undefined) throw new InvalidCursorError("Invalid cursor for stars sort");
      cursorCondition = or(
        lt(repos.stars, cursor.s),
        and(eq(repos.stars, cursor.s), lt(repos.id, cursor.i)),
      );
    }
  } else if (filters.sort === "newest") {
    orderBy = [sql`${repos.listedAt} desc nulls last`, sql`${repos.id} desc nulls last`];
    if (filters.cursor !== undefined) {
      const cursor = decodeCursor(filters.cursor, repoCursorSchema);
      if (cursor.l === undefined) throw new InvalidCursorError("Invalid cursor for newest sort");
      const listedAt = new Date(cursor.l);
      if (Number.isNaN(listedAt.getTime())) throw new InvalidCursorError("Invalid cursor date");
      cursorCondition = or(
        lt(repos.listedAt, listedAt),
        and(eq(repos.listedAt, listedAt), lt(repos.id, cursor.i)),
      );
    }
  } else {
    // Default trending order matches repos_review_status_trending_idx (DESC NULLS LAST).
    orderBy = [sql`${repos.trendingScore} desc nulls last`, sql`${repos.id} desc nulls last`];
    if (filters.cursor !== undefined) {
      const cursor = decodeCursor(filters.cursor, repoCursorSchema);
      if (cursor.v === undefined) throw new InvalidCursorError("Invalid cursor for trending sort");
      cursorCondition = or(
        lt(repos.trendingScore, cursor.v),
        and(eq(repos.trendingScore, cursor.v), lt(repos.id, cursor.i)),
      );
    }
  }
  if (cursorCondition !== undefined) {
    conditions.push(cursorCondition);
  }

  const rows = await db
    .select({
      id: repos.id,
      githubId: repos.githubId,
      nodeId: repos.nodeId,
      owner: repos.owner,
      name: repos.name,
      fullName: repos.fullName,
      description: repos.description,
      summary: repos.summary,
      primaryLanguage: repos.primaryLanguage,
      topics: repos.topics,
      licenseSpdx: repos.licenseSpdx,
      stars: repos.stars,
      forks: repos.forks,
      openIssuesCount: repos.openIssuesCount,
      pushedAt: repos.pushedAt,
      githubCreatedAt: repos.githubCreatedAt,
      defaultBranch: repos.defaultBranch,
      isArchived: repos.isArchived,
      isFork: repos.isFork,
      status: repos.status,
      listedAt: repos.listedAt,
      lastSyncedAt: repos.lastSyncedAt,
      trendingScore: repos.trendingScore,
      beginnerIssueCount: sql<number>`(
        SELECT COUNT(*)::int FROM issues bi
        WHERE bi.repo_id = ${sql.raw('"repos"."id"')} AND bi.state = 'open'
          AND EXISTS (SELECT 1 FROM unnest(bi.labels) AS lab WHERE lower(lab) = 'good first issue')
      )`,
    })
    .from(repos)
    .where(and(...conditions))
    .orderBy(...orderBy)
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
    beginnerIssueCount: row.beginnerIssueCount,
  }));

  const last = pageRows[pageRows.length - 1];
  let nextCursor: string | null = null;
  if (hasMore && last !== undefined) {
    if (filters.sort === "stars") {
      nextCursor = encodeCursor({ s: String(last.stars), i: last.id });
    } else if (filters.sort === "newest") {
      nextCursor = encodeCursor({ l: last.listedAt?.toISOString() ?? "", i: last.id });
    } else {
      nextCursor = encodeCursor({ v: last.trendingScore, i: last.id });
    }
  }
  return { items, nextCursor };
}

/** Full name for a repo UUID, used by the web revalidate endpoint's tag mapping. */
export async function getRepoFullNameById(db: Database, repoId: string): Promise<string | null> {
  const rows = await db
    .select({ fullName: repos.fullName })
    .from(repos)
    .where(eq(repos.id, repoId))
    .limit(1);
  return rows[0]?.fullName ?? null;
}

export interface RepoFilterOptions {
  readonly languages: string[];
  readonly topics: string[];
  readonly licenses: string[];
}

const facetValuesSchema = z.object({
  languages: z.array(z.string()).nullable(),
  topics: z.array(z.string()).nullable(),
  licenses: z.array(z.string()).nullable(),
});

/** Distinct filter values for approved+listed repos in a single statement (capped). */
export async function getRepoFilterOptions(db: Database): Promise<RepoFilterOptions> {
  const rows = await db.execute(sql`
    SELECT
      (SELECT json_agg(value) FROM (
         SELECT DISTINCT primary_language AS value FROM repos
         WHERE review_state = 'approved' AND status = 'listed' AND primary_language IS NOT NULL ORDER BY 1 LIMIT 50) s) AS languages,
      (SELECT json_agg(value) FROM (
         SELECT DISTINCT t AS value FROM repos r, unnest(r.topics) AS t
         WHERE r.review_state = 'approved' AND r.status = 'listed' ORDER BY 1 LIMIT 50) s) AS topics,
      (SELECT json_agg(value) FROM (
         SELECT DISTINCT license_spdx AS value FROM repos
         WHERE review_state = 'approved' AND status = 'listed' AND license_spdx IS NOT NULL ORDER BY 1 LIMIT 50) s) AS licenses
  `);
  const rawRows = (rows as unknown as { rows: unknown[] }).rows;
  const parsed = facetValuesSchema.safeParse(rawRows[0] ?? {});
  if (!parsed.success) {
    return { languages: [], topics: [], licenses: [] };
  }
  return {
    languages: parsed.data.languages ?? [],
    topics: parsed.data.topics ?? [],
    licenses: parsed.data.licenses ?? [],
  };
}
