import { PROVISIONAL_GRACE_HOURS } from "@osquest/core";
import { and, eq, gte, lt, lte, or, type SQL, sql } from "drizzle-orm";
import { z } from "zod";
import type { Database } from "../client";
import { issues, repos } from "../schema";
import { decodeCursor, encodeCursor, InvalidCursorError, parseInput, UUID_REGEX } from "./cursor";
import type { Page } from "./repos";

/**
 * Public visibility policy shared by every public issue query:
 * - the owning repository must be approved in review AND listed;
 * - `rated` issues are eligible immediately;
 * - `manual_review` issues are never eligible;
 * - `pending` / `rating_failed` issues are provisional and become eligible only
 *   after the strict 24h grace window (`created_at < now() - interval '24h'`).
 */
const reposPublicVisibility = sql`(${repos.reviewState} = 'approved' AND ${repos.status} = 'listed')`;

const issuesPublicEligibility = sql`(
  ${issues.ratingState} = 'rated'
  OR (
    ${issues.ratingState} IN ('pending', 'rating_failed')
    AND ${issues.createdAt} < now() - (${PROVISIONAL_GRACE_HOURS} * interval '1 hour')
  )
)`;

export type IssueState = "open" | "closed";
export type RatingSource = "heuristic" | "label" | "manual" | "ai" | "calibrated";

export interface IssueListItem {
  readonly id: string;
  readonly githubId: string;
  readonly nodeId: string;
  readonly repoId: string;
  readonly repoFullName: string;
  readonly primaryLanguage: string | null;
  readonly repoStars: number;
  readonly repoGithubCreatedAt: Date | null;
  readonly number: number;
  readonly title: string;
  readonly bodyExcerpt: string | null;
  readonly state: IssueState;
  readonly labels: string[];
  readonly commentsCount: number;
  readonly authorLogin: string | null;
  readonly githubCreatedAt: Date;
  readonly githubUpdatedAt: Date;
  readonly rating: number;
  readonly ratingSource: RatingSource;
  readonly ratingReasons: readonly string[];
  readonly points: number;
  readonly lastSyncedAt: Date | null;
}

export type IssueSort = "updated" | "newest" | "discussed" | "rating";

const ratingFilterSchema = z.number().int().min(500).max(2500);

const listIssuesSchema = z
  .object({
    repoId: z.string().regex(UUID_REGEX).optional(),
    state: z.enum(["open", "closed"]).optional(),
    language: z.string().trim().min(1).max(100).optional(),
    label: z.string().trim().min(1).max(100).optional(),
    minRating: ratingFilterSchema.optional(),
    maxRating: ratingFilterSchema.optional(),
    minPoints: z.number().int().min(0).max(100_000).optional(),
    maxPoints: z.number().int().min(0).max(100_000).optional(),
    sort: z.enum(["updated", "newest", "discussed", "rating"]).default("updated"),
    cursor: z.string().trim().min(1).optional(),
    limit: z.number().int().min(1).max(50).default(20),
  })
  .refine(
    (value) =>
      value.minRating === undefined ||
      value.maxRating === undefined ||
      value.minRating <= value.maxRating,
    { message: "minRating must be <= maxRating" },
  )
  .refine(
    (value) =>
      value.minPoints === undefined ||
      value.maxPoints === undefined ||
      value.minPoints <= value.maxPoints,
    { message: "minPoints must be <= maxPoints" },
  );

export type ListIssuesInput = z.input<typeof listIssuesSchema>;

const issueCursorSchema = z
  .object({
    u: z
      .string()
      .refine((value) => !Number.isNaN(Date.parse(value)), "invalid date")
      .optional(),
    c: z
      .string()
      .refine((value) => !Number.isNaN(Date.parse(value)), "invalid date")
      .optional(),
    n: z
      .string()
      .regex(/^\d+$/)
      .transform((value) => Number.parseInt(value, 10))
      .optional(),
    r: z
      .string()
      .regex(/^\d+$/)
      .transform((value) => Number.parseInt(value, 10))
      .optional(),
    i: z.string().regex(UUID_REGEX),
  })
  .refine(
    (value) =>
      value.u !== undefined ||
      value.c !== undefined ||
      value.n !== undefined ||
      value.r !== undefined,
    {
      message: "cursor is missing its sort key",
    },
  );

export async function listIssues(
  db: Database,
  input: ListIssuesInput = {},
): Promise<Page<IssueListItem>> {
  const filters = parseInput(listIssuesSchema, input);
  const conditions: SQL[] = [reposPublicVisibility, issuesPublicEligibility];

  if (filters.repoId !== undefined) {
    conditions.push(eq(issues.repoId, filters.repoId));
  }
  if (filters.state !== undefined) {
    conditions.push(eq(issues.state, filters.state));
  }
  if (filters.label !== undefined) {
    conditions.push(sql`${issues.labels} @> ARRAY[${filters.label}]::text[]`);
  }
  if (filters.language !== undefined) {
    conditions.push(eq(repos.primaryLanguage, filters.language));
  }
  if (filters.minRating !== undefined) {
    conditions.push(gte(issues.rating, filters.minRating));
  }
  if (filters.maxRating !== undefined) {
    conditions.push(lte(issues.rating, filters.maxRating));
  }
  if (filters.minPoints !== undefined) {
    conditions.push(gte(issues.points, filters.minPoints));
  }
  if (filters.maxPoints !== undefined) {
    conditions.push(lte(issues.points, filters.maxPoints));
  }

  let cursorCondition: SQL | undefined;
  let orderBy: SQL[];
  if (filters.sort === "newest") {
    orderBy = [sql`${issues.githubCreatedAt} desc nulls last`, sql`${issues.id} desc nulls last`];
    if (filters.cursor !== undefined) {
      const cursor = decodeCursor(filters.cursor, issueCursorSchema);
      if (cursor.c === undefined) throw new InvalidCursorError("Invalid cursor for newest sort");
      const createdAt = new Date(cursor.c);
      cursorCondition = or(
        lt(issues.githubCreatedAt, createdAt),
        and(eq(issues.githubCreatedAt, createdAt), lt(issues.id, cursor.i)),
      );
    }
  } else if (filters.sort === "discussed") {
    orderBy = [
      sql`${issues.commentsCount} desc nulls last`,
      sql`${issues.githubUpdatedAt} desc nulls last`,
      sql`${issues.id} desc nulls last`,
    ];
    if (filters.cursor !== undefined) {
      const cursor = decodeCursor(filters.cursor, issueCursorSchema);
      if (cursor.n === undefined || cursor.u === undefined) {
        throw new InvalidCursorError("Invalid cursor for discussed sort");
      }
      const updatedAt = new Date(cursor.u);
      cursorCondition = or(
        lt(issues.commentsCount, cursor.n),
        and(
          eq(issues.commentsCount, cursor.n),
          or(
            lt(issues.githubUpdatedAt, updatedAt),
            and(eq(issues.githubUpdatedAt, updatedAt), lt(issues.id, cursor.i)),
          ),
        ),
      );
    }
  } else if (filters.sort === "rating") {
    // Matches issues_state_rating_id_idx (rating DESC, id DESC).
    orderBy = [sql`${issues.rating} desc`, sql`${issues.id} desc`];
    if (filters.cursor !== undefined) {
      const cursor = decodeCursor(filters.cursor, issueCursorSchema);
      if (cursor.r === undefined) {
        throw new InvalidCursorError("Invalid cursor for rating sort");
      }
      cursorCondition = or(
        lt(issues.rating, cursor.r),
        and(eq(issues.rating, cursor.r), lt(issues.id, cursor.i)),
      );
    }
  } else {
    // Default matches issues_github_updated_at_idx (DESC NULLS LAST).
    orderBy = [sql`${issues.githubUpdatedAt} desc nulls last`, sql`${issues.id} desc nulls last`];
    if (filters.cursor !== undefined) {
      const cursor = decodeCursor(filters.cursor, issueCursorSchema);
      if (cursor.u === undefined) throw new InvalidCursorError("Invalid cursor for updated sort");
      const updatedAt = new Date(cursor.u);
      cursorCondition = or(
        lt(issues.githubUpdatedAt, updatedAt),
        and(eq(issues.githubUpdatedAt, updatedAt), lt(issues.id, cursor.i)),
      );
    }
  }
  if (cursorCondition !== undefined) {
    conditions.push(cursorCondition);
  }

  const rows = await db
    .select({
      issue: issues,
      repoFullName: repos.fullName,
      primaryLanguage: repos.primaryLanguage,
      repoStars: repos.stars,
      repoGithubCreatedAt: repos.githubCreatedAt,
    })
    .from(issues)
    .innerJoin(repos, eq(issues.repoId, repos.id))
    .where(and(...conditions))
    .orderBy(...orderBy)
    .limit(filters.limit + 1);

  const hasMore = rows.length > filters.limit;
  const pageRows = hasMore ? rows.slice(0, filters.limit) : rows;
  const items: IssueListItem[] = pageRows.map(
    ({ issue, repoFullName, primaryLanguage, repoStars, repoGithubCreatedAt }) => ({
      id: issue.id,
      githubId: issue.githubId.toString(),
      nodeId: issue.nodeId,
      repoId: issue.repoId,
      repoFullName,
      primaryLanguage,
      repoStars,
      repoGithubCreatedAt,
      number: issue.number,
      title: issue.title,
      bodyExcerpt: issue.bodyExcerpt,
      state: issue.state,
      labels: issue.labels,
      commentsCount: issue.commentsCount,
      authorLogin: issue.authorLogin,
      githubCreatedAt: issue.githubCreatedAt,
      githubUpdatedAt: issue.githubUpdatedAt,
      rating: issue.rating,
      ratingSource: issue.ratingSource,
      ratingReasons: issue.ratingReasons,
      points: issue.points,
      lastSyncedAt: issue.lastSyncedAt,
    }),
  );

  const last = pageRows[pageRows.length - 1];
  let nextCursor: string | null = null;
  if (hasMore && last !== undefined) {
    if (filters.sort === "newest") {
      nextCursor = encodeCursor({ c: last.issue.githubCreatedAt.toISOString(), i: last.issue.id });
    } else if (filters.sort === "discussed") {
      nextCursor = encodeCursor({
        n: String(last.issue.commentsCount),
        u: last.issue.githubUpdatedAt.toISOString(),
        i: last.issue.id,
      });
    } else if (filters.sort === "rating") {
      nextCursor = encodeCursor({ r: String(last.issue.rating), i: last.issue.id });
    } else {
      nextCursor = encodeCursor({ u: last.issue.githubUpdatedAt.toISOString(), i: last.issue.id });
    }
  }
  return { items, nextCursor };
}

const getRepoWithIssuesSchema = z
  .object({
    owner: z.string().trim().min(1).max(100),
    name: z.string().trim().min(1).max(100),
    state: z.enum(["open", "closed"]).optional(),
    label: z.string().trim().min(1).max(100).optional(),
    minRating: ratingFilterSchema.optional(),
    maxRating: ratingFilterSchema.optional(),
    sort: z.enum(["updated", "newest", "discussed", "rating"]).default("updated"),
    cursor: z.string().trim().min(1).optional(),
    limit: z.number().int().min(1).max(50).default(20),
  })
  .refine(
    (value) =>
      value.minRating === undefined ||
      value.maxRating === undefined ||
      value.minRating <= value.maxRating,
    { message: "minRating must be <= maxRating" },
  );

export type GetRepoWithIssuesInput = z.input<typeof getRepoWithIssuesSchema>;

export interface RepoMaintainerRef {
  readonly login: string;
  readonly source: "contributor" | "codeowners" | "submitter";
  readonly rank: number;
}

const maintainersSchema = z.array(
  z.object({
    login: z.string(),
    source: z.enum(["contributor", "codeowners", "submitter"]),
    rank: z.number(),
  }),
);

export async function getRepoWithIssues(
  db: Database,
  input: GetRepoWithIssuesInput,
): Promise<{
  repo: typeof repos.$inferSelect & {
    readonly beginnerIssueCount: number;
    readonly maintainers: RepoMaintainerRef[];
  };
  issues: Page<IssueListItem>;
} | null> {
  const filters = parseInput(getRepoWithIssuesSchema, input);
  const repoRows = await db
    .select({
      repo: repos,
      beginnerIssueCount: sql<number>`(
        SELECT COUNT(*)::int FROM issues bi
        WHERE bi.repo_id = ${sql.raw('"repos"."id"')} AND bi.state = 'open'
          AND EXISTS (SELECT 1 FROM unnest(bi.labels) AS lab WHERE lower(lab) = 'good first issue')
      )`,
      maintainers: sql<unknown>`COALESCE((
        SELECT json_agg(json_build_object('login', rm.github_login, 'source', rm.source, 'rank', rm.rank)
                        ORDER BY rm.source, rm.rank)
        FROM repo_maintainers rm WHERE rm.repo_id = ${sql.raw('"repos"."id"')}
      ), '[]'::json)`,
    })
    .from(repos)
    .where(
      and(
        eq(repos.owner, filters.owner),
        eq(repos.name, filters.name),
        eq(repos.reviewState, "approved"),
        eq(repos.status, "listed"),
      ),
    )
    .limit(1);
  const found = repoRows[0];
  if (found === undefined) {
    return null;
  }
  const maintainersParsed = maintainersSchema.safeParse(found.maintainers);
  const repo = {
    ...found.repo,
    beginnerIssueCount: found.beginnerIssueCount,
    maintainers: maintainersParsed.success ? maintainersParsed.data : [],
  };

  const issueInput: ListIssuesInput = {
    repoId: repo.id,
    limit: filters.limit,
    sort: filters.sort,
    ...(filters.state === undefined ? {} : { state: filters.state }),
    ...(filters.minRating === undefined ? {} : { minRating: filters.minRating }),
    ...(filters.maxRating === undefined ? {} : { maxRating: filters.maxRating }),
    ...(filters.label === undefined ? {} : { label: filters.label }),
    ...(filters.cursor === undefined ? {} : { cursor: filters.cursor }),
  };
  const page = await listIssues(db, issueInput);
  return { repo, issues: page };
}
