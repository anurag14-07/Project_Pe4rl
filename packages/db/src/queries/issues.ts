import { and, eq, lt, or, type SQL, sql } from "drizzle-orm";
import { z } from "zod";
import type { Database } from "../client";
import { issues, repos } from "../schema";
import { decodeCursor, encodeCursor, parseInput, QueryInputError, UUID_REGEX } from "./cursor";
import type { Page } from "./repos";

export type Difficulty = "easy" | "medium" | "hard";
export type IssueState = "open" | "closed";

export interface IssueListItem {
  readonly id: string;
  readonly githubId: string;
  readonly nodeId: string;
  readonly repoId: string;
  readonly repoFullName: string;
  readonly number: number;
  readonly title: string;
  readonly bodyExcerpt: string | null;
  readonly state: IssueState;
  readonly labels: string[];
  readonly commentsCount: number;
  readonly authorLogin: string | null;
  readonly githubCreatedAt: Date;
  readonly githubUpdatedAt: Date;
  readonly difficulty: Difficulty;
  readonly difficultySource: "heuristic" | "label" | "manual";
  readonly points: number;
  readonly lastSyncedAt: Date | null;
}

const listIssuesSchema = z.object({
  repoId: z.string().regex(UUID_REGEX).optional(),
  state: z.enum(["open", "closed"]).optional(),
  difficulty: z.enum(["easy", "medium", "hard"]).optional(),
  label: z.string().trim().min(1).max(100).optional(),
  includeUnlisted: z.boolean().default(false),
  cursor: z.string().trim().min(1).optional(),
  limit: z.number().int().min(1).max(50).default(20),
});

export type ListIssuesInput = z.input<typeof listIssuesSchema>;

const issueCursorSchema = z.object({
  u: z.string().refine((value) => !Number.isNaN(Date.parse(value)), "invalid date"),
  i: z.string().regex(UUID_REGEX),
});

export async function listIssues(
  db: Database,
  input: ListIssuesInput = {},
): Promise<Page<IssueListItem>> {
  const filters = parseInput(listIssuesSchema, input);
  const conditions: SQL[] = [];

  if (!filters.includeUnlisted) {
    conditions.push(eq(repos.status, "listed"));
  }
  if (filters.repoId !== undefined) {
    conditions.push(eq(issues.repoId, filters.repoId));
  }
  if (filters.state !== undefined) {
    conditions.push(eq(issues.state, filters.state));
  }
  if (filters.difficulty !== undefined) {
    conditions.push(eq(issues.difficulty, filters.difficulty));
  }
  if (filters.label !== undefined) {
    conditions.push(sql`${issues.labels} @> ARRAY[${filters.label}]::text[]`);
  }
  if (filters.cursor !== undefined) {
    const cursor = decodeCursor(filters.cursor, issueCursorSchema);
    const updatedAt = new Date(cursor.u);
    const cursorCondition = or(
      lt(issues.githubUpdatedAt, updatedAt),
      and(eq(issues.githubUpdatedAt, updatedAt), lt(issues.id, cursor.i)),
    );
    if (cursorCondition !== undefined) {
      conditions.push(cursorCondition);
    }
  }

  const rows = await db
    .select({ issue: issues, repoFullName: repos.fullName })
    .from(issues)
    .innerJoin(repos, eq(issues.repoId, repos.id))
    .where(conditions.length > 0 ? and(...conditions) : undefined)
    // Must match issues_github_updated_at_idx (DESC NULLS LAST) to avoid a sort.
    .orderBy(sql`${issues.githubUpdatedAt} desc nulls last`, sql`${issues.id} desc nulls last`)
    .limit(filters.limit + 1);

  const hasMore = rows.length > filters.limit;
  const pageRows = hasMore ? rows.slice(0, filters.limit) : rows;
  const items: IssueListItem[] = pageRows.map(({ issue, repoFullName }) => ({
    id: issue.id,
    githubId: issue.githubId.toString(),
    nodeId: issue.nodeId,
    repoId: issue.repoId,
    repoFullName,
    number: issue.number,
    title: issue.title,
    bodyExcerpt: issue.bodyExcerpt,
    state: issue.state,
    labels: issue.labels,
    commentsCount: issue.commentsCount,
    authorLogin: issue.authorLogin,
    githubCreatedAt: issue.githubCreatedAt,
    githubUpdatedAt: issue.githubUpdatedAt,
    difficulty: issue.difficulty,
    difficultySource: issue.difficultySource,
    points: issue.points,
    lastSyncedAt: issue.lastSyncedAt,
  }));

  const last = pageRows[pageRows.length - 1];
  return {
    items,
    nextCursor:
      hasMore && last !== undefined
        ? encodeCursor({ u: last.issue.githubUpdatedAt.toISOString(), i: last.issue.id })
        : null,
  };
}

const getRepoWithIssuesSchema = z.object({
  owner: z.string().trim().min(1).max(100),
  name: z.string().trim().min(1).max(100),
  state: z.enum(["open", "closed"]).optional(),
  difficulty: z.enum(["easy", "medium", "hard"]).optional(),
  label: z.string().trim().min(1).max(100).optional(),
  cursor: z.string().trim().min(1).optional(),
  limit: z.number().int().min(1).max(50).default(20),
});

export type GetRepoWithIssuesInput = z.input<typeof getRepoWithIssuesSchema>;

export async function getRepoWithIssues(
  db: Database,
  input: GetRepoWithIssuesInput,
): Promise<{
  repo: typeof repos.$inferSelect;
  issues: Page<IssueListItem>;
} | null> {
  const filters = parseInput(getRepoWithIssuesSchema, input);
  const repoRows = await db
    .select()
    .from(repos)
    .where(and(eq(repos.owner, filters.owner), eq(repos.name, filters.name)))
    .limit(1);
  const repo = repoRows[0];
  if (repo === undefined) {
    return null;
  }

  const issueInput: ListIssuesInput = {
    repoId: repo.id,
    includeUnlisted: true,
    limit: filters.limit,
    ...(filters.state === undefined ? {} : { state: filters.state }),
    ...(filters.difficulty === undefined ? {} : { difficulty: filters.difficulty }),
    ...(filters.label === undefined ? {} : { label: filters.label }),
    ...(filters.cursor === undefined ? {} : { cursor: filters.cursor }),
  };
  const page = await listIssues(db, issueInput);
  return { repo, issues: page };
}

export function assertKnownDifficulty(value: string): Difficulty {
  if (value === "easy" || value === "medium" || value === "hard") {
    return value;
  }
  throw new QueryInputError("Unknown difficulty");
}
