import type { RepoFacts } from "@osquest/github";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";

export type RepoStatus = "listed" | "hidden" | "removed";

const repoRowSchema = z.object({
  id: z.string(),
  github_id: z.string(),
  node_id: z.string(),
  owner: z.string(),
  name: z.string(),
  full_name: z.string(),
  description: z.string().nullable(),
  summary: z.string().nullable(),
  primary_language: z.string().nullable(),
  topics: z.array(z.string()),
  license_spdx: z.string().nullable(),
  stars: z.number(),
  forks: z.number(),
  open_issues_count: z.number(),
  pushed_at: z.date().nullable(),
  github_created_at: z.date().nullable(),
  default_branch: z.string(),
  is_archived: z.boolean(),
  is_fork: z.boolean(),
  status: z.enum(["listed", "hidden", "removed"]),
  listed_at: z.date().nullable(),
  last_synced_at: z.date().nullable(),
  trending_score: z.string(),
  created_at: z.date(),
  updated_at: z.date(),
});

export interface RepoRow {
  readonly id: string;
  readonly githubId: bigint;
  readonly nodeId: string;
  readonly owner: string;
  readonly name: string;
  readonly fullName: string;
  readonly description: string | null;
  readonly summary: string | null;
  readonly primaryLanguage: string | null;
  readonly topics: readonly string[];
  readonly licenseSpdx: string | null;
  readonly stars: number;
  readonly forks: number;
  readonly openIssuesCount: number;
  readonly pushedAt: Date | null;
  readonly githubCreatedAt: Date | null;
  readonly defaultBranch: string;
  readonly isArchived: boolean;
  readonly isFork: boolean;
  readonly status: RepoStatus;
  readonly listedAt: Date | null;
  readonly lastSyncedAt: Date | null;
  readonly trendingScore: string;
}

const REPO_COLUMNS = `id, github_id, node_id, owner, name, full_name, description, summary,
  primary_language, topics, license_spdx, stars, forks, open_issues_count, pushed_at,
  github_created_at, default_branch, is_archived, is_fork, status, listed_at, last_synced_at,
  trending_score, created_at, updated_at`;

function toRepoRow(raw: unknown): RepoRow {
  const parsed = repoRowSchema.parse(raw);
  return {
    id: parsed.id,
    githubId: BigInt(parsed.github_id),
    nodeId: parsed.node_id,
    owner: parsed.owner,
    name: parsed.name,
    fullName: parsed.full_name,
    description: parsed.description,
    summary: parsed.summary,
    primaryLanguage: parsed.primary_language,
    topics: parsed.topics,
    licenseSpdx: parsed.license_spdx,
    stars: parsed.stars,
    forks: parsed.forks,
    openIssuesCount: parsed.open_issues_count,
    pushedAt: parsed.pushed_at,
    githubCreatedAt: parsed.github_created_at,
    defaultBranch: parsed.default_branch,
    isArchived: parsed.is_archived,
    isFork: parsed.is_fork,
    status: parsed.status,
    listedAt: parsed.listed_at,
    lastSyncedAt: parsed.last_synced_at,
    trendingScore: parsed.trending_score,
  };
}

type Querier = Pool | PoolClient;

async function oneRepo(querier: Querier, text: string, params: unknown[]): Promise<RepoRow | null> {
  const result = await querier.query(text, params);
  const row = result.rows[0] as unknown;
  return row === undefined ? null : toRepoRow(row);
}

export async function getRepoById(querier: Querier, repoId: string): Promise<RepoRow | null> {
  return oneRepo(querier, `SELECT ${REPO_COLUMNS} FROM repos WHERE id = $1`, [repoId]);
}

export async function getRepoByFullName(
  querier: Querier,
  fullName: string,
): Promise<RepoRow | null> {
  return oneRepo(
    querier,
    `SELECT ${REPO_COLUMNS} FROM repos WHERE lower(full_name::text) = lower($1)`,
    [fullName],
  );
}

export interface UpsertRepoOptions {
  /** Status used only for a brand-new row. Existing rows keep their status. */
  readonly insertStatus: RepoStatus;
}

/** Upserts facts by GitHub ID (the identity). Never changes an existing row's status. */
export async function upsertRepoFacts(
  querier: Querier,
  facts: RepoFacts,
  options: UpsertRepoOptions,
): Promise<{ readonly row: RepoRow; readonly inserted: boolean }> {
  const listedAt = options.insertStatus === "listed" ? new Date() : null;
  const result = await querier.query(
    `INSERT INTO repos (
       github_id, node_id, owner, name, full_name, description, primary_language, topics,
       license_spdx, stars, forks, open_issues_count, pushed_at, github_created_at,
       default_branch, is_archived, is_fork, status, listed_at
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)
     ON CONFLICT (github_id) DO UPDATE SET
       node_id = EXCLUDED.node_id,
       owner = EXCLUDED.owner,
       name = EXCLUDED.name,
       full_name = EXCLUDED.full_name,
       description = EXCLUDED.description,
       primary_language = EXCLUDED.primary_language,
       topics = EXCLUDED.topics,
       license_spdx = EXCLUDED.license_spdx,
       stars = EXCLUDED.stars,
       forks = EXCLUDED.forks,
       open_issues_count = EXCLUDED.open_issues_count,
       pushed_at = EXCLUDED.pushed_at,
       github_created_at = EXCLUDED.github_created_at,
       default_branch = EXCLUDED.default_branch,
       is_archived = EXCLUDED.is_archived,
       is_fork = EXCLUDED.is_fork,
       status = CASE
         WHEN repos.status = 'removed' THEN repos.status
         WHEN EXCLUDED.status = 'listed' THEN 'listed'
         ELSE repos.status END,
       listed_at = CASE WHEN EXCLUDED.status = 'listed' THEN COALESCE(repos.listed_at, EXCLUDED.listed_at) ELSE repos.listed_at END
     RETURNING *, (xmax = 0) AS __inserted`,
    [
      facts.githubId.toString(),
      facts.nodeId,
      facts.owner,
      facts.name,
      facts.fullName,
      facts.description,
      facts.primaryLanguage,
      [...facts.topics],
      facts.licenseSpdx,
      facts.stars,
      facts.forks,
      facts.openIssuesCount,
      facts.pushedAt,
      facts.createdAt,
      facts.defaultBranch,
      facts.isArchived,
      facts.isFork,
      options.insertStatus,
      listedAt,
    ],
  );
  const raw = result.rows[0] as Record<string, unknown>;
  const inserted = raw.__inserted === true;
  delete raw.__inserted;
  return { row: toRepoRow(raw), inserted };
}

export async function setRepoStatus(
  querier: Querier,
  repoId: string,
  status: RepoStatus,
): Promise<void> {
  await querier.query("UPDATE repos SET status = $2 WHERE id = $1", [repoId, status]);
}

export async function promoteRepoToListed(
  querier: Querier,
  repoId: string,
  at: Date,
): Promise<void> {
  await querier.query(
    `UPDATE repos SET status = 'listed', listed_at = COALESCE(listed_at, $2)
     WHERE id = $1 AND status <> 'removed'`,
    [repoId, at],
  );
}

export async function touchRepoSynced(querier: Querier, repoId: string, at: Date): Promise<void> {
  await querier.query("UPDATE repos SET last_synced_at = $2 WHERE id = $1", [repoId, at]);
}

export async function setRepoSummary(
  querier: Querier,
  repoId: string,
  summary: string,
): Promise<boolean> {
  const result = await querier.query(
    `UPDATE repos SET summary = $2 WHERE id = $1 AND (summary IS NULL OR btrim(summary) = '')`,
    [repoId, summary],
  );
  return (result.rowCount ?? 0) > 0;
}

export async function insertAudit(
  querier: Querier,
  action: string,
  target: string,
  meta: Record<string, unknown>,
): Promise<void> {
  await querier.query("INSERT INTO audit_log (action, target, meta) VALUES ($1, $2, $3::jsonb)", [
    action,
    target,
    JSON.stringify(meta),
  ]);
}

/** Consecutive not_found audits for a repo since its last successful sync marker. */
export async function countConsecutiveNotFound(querier: Querier, repoId: string): Promise<number> {
  const result = await querier.query(
    `SELECT COUNT(*)::int AS n FROM audit_log
     WHERE target = $1 AND action = 'repo.not_found'
       AND created_at > COALESCE(
         (SELECT MAX(created_at) FROM audit_log WHERE target = $1 AND action = 'repo.synced'),
         '-infinity'::timestamptz)`,
    [repoId],
  );
  const row = result.rows[0] as { n: number } | undefined;
  return row?.n ?? 0;
}

export interface MaintainerInput {
  readonly login: string;
  readonly rank: number;
}

/** Replaces one maintainer source set atomically; reruns converge to identical rows. */
export async function replaceMaintainers(
  pool: Pool,
  repoId: string,
  source: "contributor" | "codeowners",
  maintainers: readonly MaintainerInput[],
): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("DELETE FROM repo_maintainers WHERE repo_id = $1 AND source = $2", [
      repoId,
      source,
    ]);
    for (const maintainer of maintainers) {
      await client.query(
        "INSERT INTO repo_maintainers (repo_id, github_login, source, rank) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING",
        [repoId, maintainer.login, source, maintainer.rank],
      );
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export interface IssueUpsertRow {
  readonly githubId: bigint;
  readonly nodeId: string;
  readonly number: number;
  readonly title: string;
  readonly bodyExcerpt: string | null;
  readonly labels: readonly string[];
  readonly commentsCount: number;
  readonly authorLogin: string | null;
  readonly githubCreatedAt: Date;
  readonly githubUpdatedAt: Date;
  readonly difficulty: "easy" | "medium" | "hard";
  readonly difficultySource: "heuristic" | "label" | "manual";
  readonly rating: number;
  readonly ratingSource: "heuristic" | "label" | "manual" | "ai" | "calibrated";
  readonly ratingReasons: readonly string[];
  readonly points: number;
}

/**
 * Upserts issues and (only when `complete`) closes open rows absent from the
 * fetched set. Manual difficulty or manual rating preserves the stored rating,
 * derived difficulty, source, reasons and points on conflict.
 */
export async function upsertIssuesAndClose(
  pool: Pool,
  repoId: string,
  rows: readonly IssueUpsertRow[],
  syncedAt: Date,
  complete: boolean,
): Promise<{ readonly closed: number }> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    for (const row of rows) {
      await client.query(
        `INSERT INTO issues (
           github_id, node_id, repo_id, number, title, body_excerpt, state, labels,
           comments_count, author_login, github_created_at, github_updated_at,
           difficulty, difficulty_source, rating, rating_source, rating_reasons,
           points, last_synced_at
         ) VALUES ($1,$2,$3,$4,$5,$6,'open',$7,$8,$9,$10,$11,$12,$13,$14,$15,$16::jsonb,$17,$18)
         ON CONFLICT (github_id) DO UPDATE SET
           node_id = EXCLUDED.node_id,
           repo_id = EXCLUDED.repo_id,
           number = EXCLUDED.number,
           title = EXCLUDED.title,
           body_excerpt = EXCLUDED.body_excerpt,
           state = 'open',
           labels = EXCLUDED.labels,
           comments_count = EXCLUDED.comments_count,
           author_login = EXCLUDED.author_login,
           github_updated_at = EXCLUDED.github_updated_at,
           difficulty = CASE WHEN issues.difficulty_source = 'manual' OR issues.rating_source = 'manual' THEN issues.difficulty ELSE EXCLUDED.difficulty END,
           difficulty_source = CASE WHEN issues.difficulty_source = 'manual' OR issues.rating_source = 'manual' THEN issues.difficulty_source ELSE EXCLUDED.difficulty_source END,
           rating = CASE WHEN issues.difficulty_source = 'manual' OR issues.rating_source = 'manual' THEN issues.rating ELSE EXCLUDED.rating END,
           rating_source = CASE WHEN issues.difficulty_source = 'manual' OR issues.rating_source = 'manual' THEN issues.rating_source ELSE EXCLUDED.rating_source END,
           rating_reasons = CASE WHEN issues.difficulty_source = 'manual' OR issues.rating_source = 'manual' THEN issues.rating_reasons ELSE EXCLUDED.rating_reasons END,
           points = CASE WHEN issues.difficulty_source = 'manual' OR issues.rating_source = 'manual' THEN issues.points ELSE EXCLUDED.points END,
           last_synced_at = EXCLUDED.last_synced_at`,
        [
          row.githubId.toString(),
          row.nodeId,
          repoId,
          row.number,
          row.title,
          row.bodyExcerpt,
          [...row.labels],
          row.commentsCount,
          row.authorLogin,
          row.githubCreatedAt,
          row.githubUpdatedAt,
          row.difficulty,
          row.difficultySource,
          row.rating,
          row.ratingSource,
          JSON.stringify(row.ratingReasons),
          row.points,
          syncedAt,
        ],
      );
    }
    let closed = 0;
    if (complete) {
      const ids = rows.map((row) => row.githubId.toString());
      const result = await client.query(
        `UPDATE issues SET state = 'closed', last_synced_at = $3
         WHERE repo_id = $1 AND state = 'open' AND github_id::text <> ALL($2::text[])`,
        [repoId, ids, syncedAt],
      );
      closed = result.rowCount ?? 0;
    }
    await client.query("COMMIT");
    return { closed };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export interface DueRepo extends RepoRow {
  readonly dueKind: "listed-hot" | "listed-quiet" | "hidden";
}

export function dueIntervalMinutes(
  repo: Pick<RepoRow, "status" | "trendingScore" | "pushedAt">,
  now: Date,
): number {
  if (repo.status === "hidden") {
    return 7 * 24 * 60;
  }
  return isHotRepo(repo, now) ? 45 : 24 * 60;
}

export function isHotRepo(repo: Pick<RepoRow, "trendingScore" | "pushedAt">, now: Date): boolean {
  const score = Number(repo.trendingScore);
  if (Number.isFinite(score) && score >= 1) {
    return true;
  }
  if (repo.pushedAt !== null) {
    const ageMs = now.getTime() - repo.pushedAt.getTime();
    return ageMs >= 0 && ageMs <= 7 * 24 * 3600_000;
  }
  return false;
}

export async function listDueRepos(pool: Pool, now: Date, limit: number): Promise<RepoRow[]> {
  const result = await pool.query(
    `SELECT ${REPO_COLUMNS} FROM repos
     WHERE status <> 'removed' AND (
       (status = 'hidden' AND (last_synced_at IS NULL OR last_synced_at <= $1::timestamptz - interval '7 days'))
       OR (status = 'listed' AND (last_synced_at IS NULL OR last_synced_at <= $1::timestamptz - CASE
            WHEN trending_score >= 1 OR (pushed_at IS NOT NULL AND pushed_at >= $1::timestamptz - interval '7 days')
            THEN interval '45 minutes' ELSE interval '24 hours' END))
     )
     ORDER BY last_synced_at ASC NULLS FIRST, id ASC
     LIMIT $2`,
    [now, limit],
  );
  return (result.rows as unknown[]).map(toRepoRow);
}

export async function listCandidates(
  pool: Pool,
  status: RepoStatus,
  limit: number,
): Promise<RepoRow[]> {
  const result = await pool.query(
    `SELECT ${REPO_COLUMNS} FROM repos WHERE status = $1
     ORDER BY pushed_at DESC NULLS LAST, full_name ASC LIMIT $2`,
    [status, limit],
  );
  return (result.rows as unknown[]).map(toRepoRow);
}

export async function insertDailySnapshots(pool: Pool, day: string): Promise<number> {
  const result = await pool.query(
    `INSERT INTO repo_snapshots (repo_id, day, stars, forks, open_issues)
     SELECT id, $1::date, stars, forks, open_issues_count FROM repos WHERE status = 'listed'
     ON CONFLICT (repo_id, day) DO NOTHING`,
    [day],
  );
  return result.rowCount ?? 0;
}

export interface TrendingInputRow {
  readonly repoId: string;
  readonly githubCreatedAt: Date;
  readonly starsGained7d: number;
  readonly forksGained7d: number;
  readonly goodFirstIssueCount: number;
}

export async function listTrendingInputs(pool: Pool, today: string): Promise<TrendingInputRow[]> {
  const repos = await pool.query(
    "SELECT id, github_created_at FROM repos WHERE status = 'listed' ORDER BY id",
  );
  const rows: TrendingInputRow[] = [];
  for (const raw of repos.rows as Array<{ id: string; github_created_at: Date | null }>) {
    const latest = await pool.query(
      `SELECT stars, forks FROM repo_snapshots WHERE repo_id = $1 AND day <= $2::date ORDER BY day DESC LIMIT 1`,
      [raw.id, today],
    );
    const baseline = await pool.query(
      `SELECT stars, forks FROM repo_snapshots WHERE repo_id = $1 AND day <= $2::date - 7 ORDER BY day DESC LIMIT 1`,
      [raw.id, today],
    );
    const latestRow = latest.rows[0] as { stars: number; forks: number } | undefined;
    const baseRow = baseline.rows[0] as { stars: number; forks: number } | undefined;
    const countResult = await pool.query(
      `SELECT COUNT(*)::int AS n FROM issues i
       WHERE i.repo_id = $1 AND i.state = 'open'
         AND EXISTS (SELECT 1 FROM unnest(i.labels) AS label WHERE lower(label) = 'good first issue')`,
      [raw.id],
    );
    const countRow = countResult.rows[0] as { n: number } | undefined;
    rows.push({
      repoId: raw.id,
      githubCreatedAt: raw.github_created_at ?? new Date(),
      starsGained7d: latestRow && baseRow ? Math.max(0, latestRow.stars - baseRow.stars) : 0,
      forksGained7d: latestRow && baseRow ? Math.max(0, latestRow.forks - baseRow.forks) : 0,
      goodFirstIssueCount: countRow?.n ?? 0,
    });
  }
  return rows;
}

export async function updateTrendingScore(
  pool: Pool,
  repoId: string,
  score: number,
): Promise<void> {
  await pool.query("UPDATE repos SET trending_score = $2::numeric WHERE id = $1", [
    repoId,
    score.toFixed(4),
  ]);
}

export interface JobRunHandle {
  readonly id: string;
}

export async function startJobRun(
  pool: Pool,
  name: string,
  meta: Record<string, unknown>,
): Promise<string> {
  const result = await pool.query(
    "INSERT INTO job_runs (name, status, stats) VALUES ($1, 'running', $2::jsonb) RETURNING id",
    [name, JSON.stringify(meta)],
  );
  return (result.rows[0] as { id: string }).id;
}

export async function finishJobRun(
  pool: Pool,
  id: string,
  status: "succeeded" | "failed",
  stats: Record<string, unknown>,
): Promise<void> {
  await pool.query(
    "UPDATE job_runs SET status = $2, finished_at = now(), stats = $3::jsonb WHERE id = $1",
    [id, status, JSON.stringify(stats)],
  );
}

export async function lastSuccessfulRuns(
  pool: Pool,
): Promise<Array<{ readonly name: string; readonly finishedAt: Date | null }>> {
  const result = await pool.query(
    `SELECT name, MAX(finished_at) AS finished_at FROM job_runs
     WHERE status = 'succeeded' GROUP BY name ORDER BY name`,
  );
  return (result.rows as Array<{ name: string; finished_at: Date | null }>).map((row) => ({
    name: row.name,
    finishedAt: row.finished_at,
  }));
}
