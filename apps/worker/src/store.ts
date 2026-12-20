import {
  manualDifficultyReasons,
  manualDifficultySchema,
  pointsForRating,
  ratingForManualDifficulty,
} from "@osquest/core";
import type { RepoFacts } from "@osquest/github";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { HOT_SYNC_INTERVAL_MINUTES, QUIET_SYNC_INTERVAL_MINUTES } from "./schedule";

export type RepoStatus = "listed" | "hidden" | "removed";
export type RepoReviewState = "pending" | "approved" | "dismissed";
export type QualityGateStatus = "pass" | "fail" | "unknown";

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
  review_state: z.enum(["pending", "approved", "dismissed"]),
  approved_by: z.string().nullable(),
  approved_at: z.date().nullable(),
  reviewed_by: z.string().nullable(),
  reviewed_at: z.date().nullable(),
  review_reason: z.string().nullable(),
  review_deferred_until: z.date().nullable(),
  discovery_evidence: z.record(z.string(), z.unknown()),
  quality_gate_status: z.enum(["pass", "fail", "unknown"]),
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
  readonly reviewState: RepoReviewState;
  readonly approvedBy: string | null;
  readonly approvedAt: Date | null;
  readonly reviewedBy: string | null;
  readonly reviewedAt: Date | null;
  readonly reviewReason: string | null;
  readonly reviewDeferredUntil: Date | null;
  readonly discoveryEvidence: Record<string, unknown>;
  readonly qualityGateStatus: QualityGateStatus;
  readonly listedAt: Date | null;
  readonly lastSyncedAt: Date | null;
  readonly trendingScore: string;
}

const REPO_COLUMNS = `id, github_id, node_id, owner, name, full_name, description, summary,
  primary_language, topics, license_spdx, stars, forks, open_issues_count, pushed_at,
  github_created_at, default_branch, is_archived, is_fork, status, review_state, approved_by,
  approved_at, reviewed_by, reviewed_at, review_reason, review_deferred_until,
  discovery_evidence, quality_gate_status, listed_at, last_synced_at, trending_score,
  created_at, updated_at`;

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
    reviewState: parsed.review_state,
    approvedBy: parsed.approved_by,
    approvedAt: parsed.approved_at,
    reviewedBy: parsed.reviewed_by,
    reviewedAt: parsed.reviewed_at,
    reviewReason: parsed.review_reason,
    reviewDeferredUntil: parsed.review_deferred_until,
    discoveryEvidence: parsed.discovery_evidence,
    qualityGateStatus: parsed.quality_gate_status,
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

/** All stored GitHub repository IDs as decimal strings (matches `RepoRow.githubId`). */
export async function listRepoGithubIds(querier: Querier): Promise<Set<string>> {
  const result = await querier.query<{ github_id: string }>(
    "SELECT github_id::text AS github_id FROM repos",
  );
  return new Set(result.rows.map((row) => row.github_id));
}

export interface UpsertRepoOptions {
  /** Status used only for a brand-new row. Existing rows keep their status except approved promotion. */
  readonly insertStatus: RepoStatus;
  /** Discovery evidence persisted while the row is still pending review. */
  readonly discoveryEvidence?: Record<string, unknown>;
  /** Quality-gate result persisted while the row is still pending review. */
  readonly qualityGateStatus?: QualityGateStatus;
  /** Clock used for listed/approval timestamps (injectable for tests). */
  readonly now?: Date;
}

/**
 * Upserts facts by GitHub ID (the identity). Brand-new rows are created as
 * approved+listed only when `insertStatus` is `listed`; otherwise they are
 * pending+hidden. On conflict review state and approval metadata are preserved,
 * removed/dismissed rows are never resurrected, status only promotes to
 * listed when the existing row is approved, and discovery evidence/gate are
 * updated only while pending.
 */
export async function upsertRepoFacts(
  querier: Querier,
  facts: RepoFacts,
  options: UpsertRepoOptions,
): Promise<{ readonly row: RepoRow; readonly inserted: boolean }> {
  const now = options.now ?? new Date();
  const insertedListed = options.insertStatus === "listed";
  const listedAt = insertedListed ? now : null;
  const reviewState: RepoReviewState = insertedListed ? "approved" : "pending";
  const approvedAt = insertedListed ? now : null;
  const discoveryEvidence = options.discoveryEvidence ?? {};
  const qualityGateStatus = options.qualityGateStatus ?? "unknown";
  const result = await querier.query(
    `INSERT INTO repos (
       github_id, node_id, owner, name, full_name, description, primary_language, topics,
       license_spdx, stars, forks, open_issues_count, pushed_at, github_created_at,
       default_branch, is_archived, is_fork, status, listed_at, review_state, approved_at,
       discovery_evidence, quality_gate_status
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22::jsonb,$23)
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
         WHEN repos.review_state <> 'approved' THEN repos.status
         WHEN EXCLUDED.status = 'listed' THEN 'listed'
         ELSE repos.status END,
       listed_at = CASE
         WHEN repos.status = 'removed' OR repos.review_state <> 'approved' THEN repos.listed_at
         WHEN EXCLUDED.status = 'listed' THEN COALESCE(repos.listed_at, EXCLUDED.listed_at)
         ELSE repos.listed_at END,
       discovery_evidence = CASE
         WHEN repos.review_state = 'pending' THEN EXCLUDED.discovery_evidence
         ELSE repos.discovery_evidence END,
       quality_gate_status = CASE
         WHEN repos.review_state = 'pending' THEN EXCLUDED.quality_gate_status
         ELSE repos.quality_gate_status END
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
      reviewState,
      approvedAt,
      JSON.stringify(discoveryEvidence),
      qualityGateStatus,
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

/**
 * Operator promotion to listed. Approves pending rows and sets approval
 * metadata; refused for removed and dismissed rows.
 */
export async function promoteRepoToListed(
  querier: Querier,
  repoId: string,
  at: Date,
): Promise<boolean> {
  const result = await querier.query(
    `UPDATE repos
     SET status = 'listed',
         listed_at = COALESCE(listed_at, $2),
         review_state = 'approved',
         approved_at = COALESCE(approved_at, $2)
     WHERE id = $1 AND status <> 'removed' AND review_state <> 'dismissed'`,
    [repoId, at],
  );
  return (result.rowCount ?? 0) > 0;
}

export async function touchRepoSynced(querier: Querier, repoId: string, at: Date): Promise<void> {
  await querier.query("UPDATE repos SET last_synced_at = $2 WHERE id = $1", [repoId, at]);
}

const pendingRepoIngestionRowSchema = z.object({
  repo_id: z.string().uuid(),
  reason: z.string(),
  requested_at: z.date(),
  review_state: z.enum(["pending", "approved", "dismissed"]),
  status: z.enum(["listed", "hidden", "removed"]),
  trending_score: z.string(),
  pushed_at: z.date().nullable(),
  last_synced_at: z.date().nullable(),
});

export interface PendingRepoIngestion {
  readonly repoId: string;
  readonly reason: string;
  readonly requestedAt: Date;
  readonly reviewState: RepoReviewState;
  readonly status: RepoStatus;
  readonly trendingScore: string;
  readonly pushedAt: Date | null;
  readonly lastSyncedAt: Date | null;
}

/** Unprocessed durable ingestion requests in request order (oldest first). */
export async function listPendingRepoIngestion(
  pool: Pool,
  limit = 1000,
): Promise<PendingRepoIngestion[]> {
  const result = await pool.query(
    `SELECT q.repo_id, q.reason, q.requested_at, r.review_state, r.status,
            r.trending_score, r.pushed_at, r.last_synced_at
     FROM repo_ingestion_queue q
     JOIN repos r ON r.id = q.repo_id
     WHERE q.processed_at IS NULL
     ORDER BY q.requested_at ASC, q.repo_id ASC
     LIMIT $1`,
    [limit],
  );
  return (result.rows as unknown[]).map((row) => {
    const parsed = pendingRepoIngestionRowSchema.parse(row);
    return {
      repoId: parsed.repo_id,
      reason: parsed.reason,
      requestedAt: parsed.requested_at,
      reviewState: parsed.review_state,
      status: parsed.status,
      trendingScore: parsed.trending_score,
      pushedAt: parsed.pushed_at,
      lastSyncedAt: parsed.last_synced_at,
    };
  });
}

/** Stamps an outbox row once; repeated calls leave the first timestamp intact. */
export async function markRepoIngestionProcessed(
  pool: Pool,
  repoId: string,
  at: Date,
): Promise<boolean> {
  const result = await pool.query(
    "UPDATE repo_ingestion_queue SET processed_at = $2 WHERE repo_id = $1 AND processed_at IS NULL",
    [repoId, at],
  );
  return (result.rowCount ?? 0) > 0;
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
  readonly mentionedFilesCount: number;
  readonly labels: readonly string[];
  readonly commentsCount: number;
  readonly authorLogin: string | null;
  readonly githubCreatedAt: Date;
  readonly githubUpdatedAt: Date;
  readonly rating: number;
  readonly ratingSource: "heuristic" | "label" | "manual";
  readonly ratingReasons: readonly string[];
  readonly points: number;
}

export interface UpsertIssuesOptions {
  /** When AI rating is configured, new rows start pending until rate-ai runs. */
  readonly aiEnabled?: boolean;
  /**
   * Curator manual difficulty hint inherited from an approved submission:
   * the lowest-numbered first `issueCount` rows are inserted/refreshed as
   * `manual` with the hint's fixed rating and `rating_state = 'rated'`.
   */
  readonly manualDifficulty?: {
    readonly difficulty: "easy" | "medium" | "hard";
    readonly issueCount: number;
  } | null;
}

/**
 * Upserts issues and (only when `complete`) closes open rows absent from the
 * fetched set. Manual, calibrated and AI ratings preserve the stored rating,
 * source, reasons, AI metadata, points and rating_state on conflict; only
 * heuristic/label rows are refreshed from the fresh classification.
 * `rating_state` for refreshed heuristic/label rows becomes `rated` when AI is
 * disabled and is preserved when AI is enabled (pending/rating_failed/
 * manual_review stay provisional or hidden until resolved).
 */
export async function upsertIssuesAndClose(
  pool: Pool,
  repoId: string,
  rows: readonly IssueUpsertRow[],
  syncedAt: Date,
  complete: boolean,
  options: UpsertIssuesOptions = {},
): Promise<{ readonly closed: number }> {
  const aiEnabled = options.aiEnabled === true;
  const hint = options.manualDifficulty ?? null;
  const manualDifficulty = hint === null ? null : manualDifficultySchema.parse(hint.difficulty);
  const manualIds = new Set<string>();
  if (hint !== null && manualDifficulty !== null) {
    const count = Number.isInteger(hint.issueCount) ? Math.max(0, hint.issueCount) : 0;
    const ordered = [...rows].sort((a, b) =>
      a.number === b.number ? (a.githubId < b.githubId ? -1 : 1) : a.number - b.number,
    );
    for (const row of ordered.slice(0, count)) {
      manualIds.add(row.githubId.toString());
    }
  }
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    for (const row of rows) {
      const isManual = manualDifficulty !== null && manualIds.has(row.githubId.toString());
      const manualRating = isManual ? ratingForManualDifficulty(manualDifficulty) : 0;
      const effective = isManual
        ? {
            rating: manualRating,
            ratingSource: "manual" as const,
            ratingReasons: manualDifficultyReasons(manualDifficulty),
            points: pointsForRating(manualRating),
          }
        : {
            rating: row.rating,
            ratingSource: row.ratingSource,
            ratingReasons: row.ratingReasons,
            points: row.points,
          };
      const initialRatingState = isManual ? "rated" : aiEnabled ? "pending" : "rated";
      await client.query(
        `INSERT INTO issues (
           github_id, node_id, repo_id, number, title, body_excerpt, mentioned_files_count,
           state, labels, comments_count, author_login, github_created_at, github_updated_at,
           rating, rating_source, rating_reasons, rating_state, points, last_synced_at
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,'open',$8,$9,$10,$11,$12,$13,$14,$15::jsonb,$16::issue_rating_state,$17,$18)
         ON CONFLICT (github_id) DO UPDATE SET
           node_id = EXCLUDED.node_id,
           repo_id = EXCLUDED.repo_id,
           number = EXCLUDED.number,
           title = EXCLUDED.title,
           body_excerpt = EXCLUDED.body_excerpt,
           mentioned_files_count = EXCLUDED.mentioned_files_count,
           state = 'open',
           labels = EXCLUDED.labels,
           comments_count = EXCLUDED.comments_count,
           author_login = EXCLUDED.author_login,
           github_updated_at = EXCLUDED.github_updated_at,
           rating = CASE WHEN issues.rating_source IN ('manual', 'calibrated', 'ai') THEN issues.rating ELSE EXCLUDED.rating END,
           rating_source = CASE WHEN issues.rating_source IN ('manual', 'calibrated', 'ai') THEN issues.rating_source ELSE EXCLUDED.rating_source END,
           rating_reasons = CASE WHEN issues.rating_source IN ('manual', 'calibrated', 'ai') THEN issues.rating_reasons ELSE EXCLUDED.rating_reasons END,
           points = CASE WHEN issues.rating_source IN ('manual', 'calibrated', 'ai') THEN issues.points ELSE EXCLUDED.points END,
           rating_state = CASE
             WHEN issues.rating_source IN ('manual', 'calibrated', 'ai') THEN issues.rating_state
             WHEN $19::boolean THEN issues.rating_state
             ELSE 'rated'::issue_rating_state END,
           last_synced_at = EXCLUDED.last_synced_at`,
        [
          row.githubId.toString(),
          row.nodeId,
          repoId,
          row.number,
          row.title,
          row.bodyExcerpt,
          row.mentionedFilesCount,
          [...row.labels],
          row.commentsCount,
          row.authorLogin,
          row.githubCreatedAt,
          row.githubUpdatedAt,
          effective.rating,
          effective.ratingSource,
          JSON.stringify(effective.ratingReasons),
          initialRatingState,
          effective.points,
          syncedAt,
          aiEnabled,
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
  readonly dueKind: "listed-hot" | "listed-quiet";
}

export function dueIntervalMinutes(
  repo: Pick<RepoRow, "trendingScore" | "pushedAt">,
  now: Date,
): number {
  return isHotRepo(repo, now) ? HOT_SYNC_INTERVAL_MINUTES : QUIET_SYNC_INTERVAL_MINUTES;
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

/**
 * Approved+listed repos whose adaptive sync interval elapsed. Pending,
 * dismissed, hidden and removed rows are never scheduled.
 */
export async function listDueRepos(pool: Pool, now: Date, limit: number): Promise<RepoRow[]> {
  const result = await pool.query(
    `SELECT ${REPO_COLUMNS} FROM repos
     WHERE review_state = 'approved' AND status = 'listed'
       AND (last_synced_at IS NULL OR last_synced_at <= $1::timestamptz - CASE
            WHEN trending_score >= 1 OR (pushed_at IS NOT NULL AND pushed_at >= $1::timestamptz - interval '7 days')
            THEN interval '45 minutes' ELSE interval '24 hours' END)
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

export interface LastSuccessfulRun {
  readonly name: string;
  readonly finishedAt: Date | null;
}

export async function lastSuccessfulRuns(pool: Pool): Promise<LastSuccessfulRun[]> {
  const result = await pool.query(
    `SELECT name, MAX(finished_at) AS finished_at FROM job_runs
     WHERE status = 'succeeded' GROUP BY name ORDER BY name`,
  );
  return (result.rows as Array<{ name: string; finished_at: Date | null }>).map((row) => ({
    name: row.name,
    finishedAt: row.finished_at,
  }));
}

const rerateCandidateRowSchema = z.object({
  id: z.string().uuid(),
  repo_id: z.string().uuid(),
  title: z.string(),
  body_excerpt: z.string().nullable(),
  mentioned_files_count: z.number().int().nullable(),
  labels: z.array(z.string()),
  comments_count: z.number().int(),
  github_created_at: z.date(),
  repo_language: z.string().nullable(),
});

export interface RerateCandidate {
  readonly id: string;
  readonly repoId: string;
  readonly title: string;
  readonly bodyExcerpt: string | null;
  readonly mentionedFilesCount: number | null;
  readonly labels: readonly string[];
  readonly commentsCount: number;
  readonly githubCreatedAt: Date;
  readonly repoLanguage: string | null;
}

/**
 * Keyset batch of heuristic/label-rated issues. Rows with ai/calibrated/manual
 * rating sources are never selected.
 */
export async function listRerateBatch(
  pool: Pool,
  afterId: string | null,
  limit: number,
): Promise<RerateCandidate[]> {
  const result = await pool.query(
    `SELECT i.id, i.repo_id, i.title, i.body_excerpt, i.mentioned_files_count, i.labels,
            i.comments_count, i.github_created_at, r.primary_language AS repo_language
     FROM issues i
     JOIN repos r ON r.id = i.repo_id
     WHERE ($1::uuid IS NULL OR i.id > $1::uuid)
       AND i.rating_source IN ('heuristic', 'label')
     ORDER BY i.id ASC
     LIMIT $2`,
    [afterId, limit],
  );
  return (result.rows as unknown[]).map((row) => {
    const parsed = rerateCandidateRowSchema.parse(row);
    return {
      id: parsed.id,
      repoId: parsed.repo_id,
      title: parsed.title,
      bodyExcerpt: parsed.body_excerpt,
      mentionedFilesCount: parsed.mentioned_files_count,
      labels: parsed.labels,
      commentsCount: parsed.comments_count,
      githubCreatedAt: parsed.github_created_at,
      repoLanguage: parsed.repo_language,
    };
  });
}

export interface RerateUpdate {
  readonly id: string;
  readonly rating: number;
  readonly ratingSource: "heuristic" | "label";
  readonly ratingReasons: readonly string[];
  readonly points: number;
}

/**
 * Applies a re-rating only if the row is still heuristic/label and only when a
 * field actually changes. Returns true when the row was updated. Never touches
 * claims.
 */
export async function updateReratedIssue(pool: Pool, update: RerateUpdate): Promise<boolean> {
  const result = await pool.query(
    `UPDATE issues
     SET rating = $2,
         rating_source = $3::issue_rating_source,
         rating_reasons = $4::jsonb,
         points = $5
     WHERE id = $1
       AND rating_source IN ('heuristic', 'label')
       AND (rating IS DISTINCT FROM $2
            OR rating_source IS DISTINCT FROM $3::issue_rating_source
            OR rating_reasons IS DISTINCT FROM $4::jsonb
            OR points IS DISTINCT FROM $5)`,
    [
      update.id,
      update.rating,
      update.ratingSource,
      JSON.stringify(update.ratingReasons),
      update.points,
    ],
  );
  return (result.rowCount ?? 0) > 0;
}

const aiRateCandidateRowSchema = z.object({
  id: z.string().uuid(),
  repo_id: z.string().uuid(),
  title: z.string(),
  body_excerpt: z.string().nullable(),
  labels: z.array(z.string()),
  comments_count: z.number().int(),
  mentioned_files_count: z.number().int().nullable(),
  github_created_at: z.date(),
  rating_source: z.enum(["heuristic", "label", "ai"]),
  rating_model: z.string().nullable(),
  rating_prompt_version: z.string().nullable(),
  rating_input_hash: z.string().nullable(),
  repo_full_name: z.string(),
  repo_language: z.string().nullable(),
  repo_description: z.string().nullable(),
});

export interface AiRateCandidate {
  readonly id: string;
  readonly repoId: string;
  readonly title: string;
  readonly bodyExcerpt: string | null;
  readonly labels: readonly string[];
  readonly commentsCount: number;
  readonly mentionedFilesCount: number | null;
  readonly githubCreatedAt: Date;
  readonly ratingSource: "heuristic" | "label" | "ai";
  readonly ratingModel: string | null;
  readonly ratingPromptVersion: string | null;
  readonly ratingInputHash: string | null;
  readonly repoFullName: string;
  readonly repoLanguage: string | null;
  readonly repoDescription: string | null;
}

/**
 * Keyset batch of issues that may be AI-rated: only issues of approved+listed
 * repos and never manual or calibrated ratings. Matching AI rows are filtered
 * by the caller using the input hash/model/prompt version.
 */
export async function listAiRateCandidates(
  pool: Pool,
  afterId: string | null,
  repoId: string | null,
  limit: number,
): Promise<AiRateCandidate[]> {
  const result = await pool.query(
    `SELECT i.id, i.repo_id, i.title, i.body_excerpt, i.labels, i.comments_count,
            i.mentioned_files_count, i.github_created_at,
            i.rating_source::text AS rating_source, i.rating_model,
            i.rating_prompt_version, i.rating_input_hash,
            r.full_name AS repo_full_name, r.primary_language AS repo_language,
            r.description AS repo_description
     FROM issues i
     JOIN repos r ON r.id = i.repo_id
     WHERE r.review_state = 'approved' AND r.status = 'listed'
       AND i.rating_source IN ('heuristic', 'label', 'ai')
       AND ($1::uuid IS NULL OR i.id > $1::uuid)
       AND ($2::uuid IS NULL OR i.repo_id = $2::uuid)
     ORDER BY i.id ASC
     LIMIT $3`,
    [afterId, repoId, limit],
  );
  return (result.rows as unknown[]).map((row) => {
    const parsed = aiRateCandidateRowSchema.parse(row);
    return {
      id: parsed.id,
      repoId: parsed.repo_id,
      title: parsed.title,
      bodyExcerpt: parsed.body_excerpt,
      labels: parsed.labels,
      commentsCount: parsed.comments_count,
      mentionedFilesCount: parsed.mentioned_files_count,
      githubCreatedAt: parsed.github_created_at,
      ratingSource: parsed.rating_source,
      ratingModel: parsed.rating_model,
      ratingPromptVersion: parsed.rating_prompt_version,
      ratingInputHash: parsed.rating_input_hash,
      repoFullName: parsed.repo_full_name,
      repoLanguage: parsed.repo_language,
      repoDescription: parsed.repo_description,
    };
  });
}

/**
 * Atomically consumes one AI call from the UTC day's budget. Returns false
 * when the day's limit is already reached. Every attempt counts.
 */
export async function consumeAiDailyBudget(
  pool: Pool,
  day: string,
  limit: number,
): Promise<boolean> {
  const result = await pool.query(
    `INSERT INTO ai_daily_usage (day, calls) VALUES ($1::date, 1)
     ON CONFLICT (day) DO UPDATE SET calls = ai_daily_usage.calls + 1
     WHERE ai_daily_usage.calls < $2
     RETURNING calls`,
    [day, limit],
  );
  return result.rows.length > 0;
}

export interface AiRatedUpdate {
  readonly id: string;
  readonly rating: number;
  readonly reason: string;
  readonly ratingState: "rated" | "manual_review";
  readonly ratingModel: string;
  readonly ratingPromptVersion: string;
  readonly ratingInputHash: string;
  readonly points: number;
}

/**
 * Stores an AI rating with its reason, provenance metadata and rating state
 * (`manual_review` when confidence is below the threshold). Guarded so
 * manual/calibrated ratings are never overwritten and only approved+listed
 * repos are rated; returns true only when something changed.
 */
export async function updateAiRatedIssue(pool: Pool, update: AiRatedUpdate): Promise<boolean> {
  const result = await pool.query(
    `UPDATE issues i
     SET rating = $2::integer,
         rating_source = 'ai'::issue_rating_source,
         rating_reasons = $3::jsonb,
         rating_state = $8::issue_rating_state,
         rating_model = $4::text,
         rating_prompt_version = $5::text,
         rating_input_hash = $6::text,
         points = $7::integer
     FROM repos r
     WHERE i.id = $1::uuid
       AND r.id = i.repo_id
       AND r.review_state = 'approved'
       AND r.status = 'listed'
       AND i.rating_source NOT IN ('manual', 'calibrated')
       AND (i.rating IS DISTINCT FROM $2::integer
            OR i.rating_source <> 'ai'::issue_rating_source
            OR i.rating_reasons IS DISTINCT FROM $3::jsonb
            OR i.rating_state IS DISTINCT FROM $8::issue_rating_state
            OR i.rating_model IS DISTINCT FROM $4::text
            OR i.rating_prompt_version IS DISTINCT FROM $5::text
            OR i.rating_input_hash IS DISTINCT FROM $6::text
            OR i.points IS DISTINCT FROM $7::integer)`,
    [
      update.id,
      update.rating,
      JSON.stringify([update.reason]),
      update.ratingModel,
      update.ratingPromptVersion,
      update.ratingInputHash,
      update.points,
      update.ratingState,
    ],
  );
  return (result.rowCount ?? 0) > 0;
}

export interface FallbackRatingUpdate {
  readonly id: string;
  readonly rating: number;
  readonly ratingSource: "label" | "heuristic";
  readonly ratingReasons: readonly string[];
  readonly points: number;
}

/**
 * Applies a heuristic/label fallback and clears AI provenance when AI rating
 * fails or the daily budget is exhausted. Marks `rating_state='rating_failed'`
 * so the row stays provisional (eligible after the 24h grace) and is picked up
 * for another AI attempt later. Never touches manual/calibrated rows or rows
 * outside approved+listed repos.
 */
export async function updateFallbackRating(
  pool: Pool,
  update: FallbackRatingUpdate,
): Promise<boolean> {
  const result = await pool.query(
    `UPDATE issues i
     SET rating = $2::integer,
         rating_source = $3::issue_rating_source,
         rating_reasons = $4::jsonb,
         rating_state = 'rating_failed'::issue_rating_state,
         rating_model = NULL,
         rating_prompt_version = NULL,
         rating_input_hash = NULL,
         points = $5::integer
     FROM repos r
     WHERE i.id = $1::uuid
       AND r.id = i.repo_id
       AND r.review_state = 'approved'
       AND r.status = 'listed'
       AND i.rating_source NOT IN ('manual', 'calibrated')
       AND (i.rating IS DISTINCT FROM $2::integer
            OR i.rating_source IS DISTINCT FROM $3::issue_rating_source
            OR i.rating_reasons IS DISTINCT FROM $4::jsonb
            OR i.rating_state IS DISTINCT FROM 'rating_failed'::issue_rating_state
            OR i.rating_model IS NOT NULL
            OR i.rating_prompt_version IS NOT NULL
            OR i.rating_input_hash IS NOT NULL
            OR i.points IS DISTINCT FROM $5::integer)`,
    [
      update.id,
      update.rating,
      update.ratingSource,
      JSON.stringify(update.ratingReasons),
      update.points,
    ],
  );
  return (result.rowCount ?? 0) > 0;
}
