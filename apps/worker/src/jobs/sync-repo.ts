import type { GetFileContentResult, RepoFacts } from "@osquest/github";
import type { JobContext } from "../context";
import { isNotFound } from "../github-port";
import type { RepoJobPayload } from "../payloads";
import {
  countConsecutiveNotFound,
  getRepoById,
  insertAudit,
  type RepoRow,
  replaceMaintainers,
  setRepoStatus,
  setRepoSummary,
  touchRepoSynced,
  upsertRepoFacts,
} from "../store";
import { parseMaintainerLogins, readmeExcerpt } from "./helpers";

const CONTRIBUTOR_LIMIT = 10;
const MAINTAINER_FILES = [
  "CODEOWNERS",
  ".github/CODEOWNERS",
  "MAINTAINERS",
  ".github/MAINTAINERS",
] as const;

async function handleNotFound(ctx: JobContext, row: RepoRow): Promise<void> {
  const prior = await countConsecutiveNotFound(ctx.pool, row.id);
  const consecutive = prior + 1;
  await insertAudit(ctx.pool, "repo.not_found", row.id, {
    githubId: row.githubId.toString(),
    fullName: row.fullName,
    consecutive,
  });
  ctx.stats.errors.push({
    repoId: row.id,
    kind: "not_found",
    message: `Repository not found on GitHub (${consecutive} consecutive)`,
  });
  if (consecutive >= 2 && row.status !== "removed") {
    await setRepoStatus(ctx.pool, row.id, "removed");
    await insertAudit(ctx.pool, "repo.removed", row.id, {
      githubId: row.githubId.toString(),
      fullName: row.fullName,
      consecutiveNotFound: consecutive,
    });
    ctx.stats.removed = true;
    ctx.stats.itemsProcessed += 1;
  } else {
    ctx.stats.pendingRemoval = true;
  }
}

async function refreshMaintainers(ctx: JobContext, row: RepoRow): Promise<void> {
  for (const path of MAINTAINER_FILES) {
    if (ctx.signal.aborted) return;
    let result: GetFileContentResult;
    try {
      result = await ctx.github.getFileContent(row.owner, row.name, path);
    } catch (error) {
      if (isNotFound(error)) {
        continue;
      }
      throw error;
    }
    if (result.notModified) {
      ctx.stats.maintainersNotModified = true;
      return; // existing repo_maintainers rows are still valid
    }
    if (result.entry.kind !== "file") {
      continue;
    }
    const content = result.entry.file.content;
    if (content === null) {
      continue;
    }
    const logins = parseMaintainerLogins(content);
    await replaceMaintainers(
      ctx.pool,
      row.id,
      "codeowners",
      logins.map((login, index) => ({ login, rank: index })),
    );
    ctx.stats.maintainerFilesFound =
      ((ctx.stats.maintainerFilesFound as number | undefined) ?? 0) + 1;
    return;
  }
  // No maintainer file found anywhere: clear stale codeowners rows.
  await replaceMaintainers(ctx.pool, row.id, "codeowners", []);
}

export async function syncRepoHandler(ctx: JobContext, payload: RepoJobPayload): Promise<void> {
  const row = await getRepoById(ctx.pool, payload.repoId);
  if (row === null) {
    ctx.stats.errors.push({
      repoId: payload.repoId,
      kind: "not_found",
      message: "Repo row not found",
    });
    throw new Error(`Repo row not found: ${payload.repoId}`);
  }
  if (row.status === "removed") {
    ctx.stats.skippedRemoved = true;
    return;
  }
  if (row.reviewState !== "approved" || row.status !== "listed") {
    ctx.stats.skippedNotEligible = true;
    return;
  }

  let facts: RepoFacts | null = null;
  let renamedFrom: string | null = null;
  try {
    const result = await ctx.github.getRepo(row.owner, row.name);
    if (!result.notModified) {
      facts = result.repo;
      renamedFrom = result.renamedFrom;
    }
  } catch (error) {
    if (isNotFound(error)) {
      await handleNotFound(ctx, row);
      await ctx.revalidate([`repo:${row.id}`, "home"], "sync-repo-not-found");
      return;
    }
    throw error;
  }

  const now = ctx.now();
  let listed = true;
  if (facts !== null) {
    const upserted = await upsertRepoFacts(ctx.pool, facts, { insertStatus: "listed", now });
    if (renamedFrom !== null) {
      ctx.stats.renamedFrom = renamedFrom;
      await insertAudit(ctx.pool, "repo.renamed", row.id, {
        githubId: facts.githubId.toString(),
        from: renamedFrom,
        to: facts.fullName,
      });
    }
    if (facts.isArchived && row.status === "listed") {
      await setRepoStatus(ctx.pool, row.id, "hidden");
      await insertAudit(ctx.pool, "repo.archived", row.id, {
        githubId: facts.githubId.toString(),
        fullName: facts.fullName,
        from: "listed",
        to: "hidden",
      });
      ctx.stats.archivedToHidden = true;
      listed = false;
    }
    void upserted;
    await insertAudit(ctx.pool, "repo.synced", row.id, {
      githubId: facts.githubId.toString(),
      fullName: facts.fullName,
    });
  } else {
    // 304: facts unchanged; record the sync marker so not_found counting resets.
    await insertAudit(ctx.pool, "repo.synced", row.id, {
      githubId: row.githubId.toString(),
      notModified: true,
    });
  }
  await touchRepoSynced(ctx.pool, row.id, now);
  ctx.stats.itemsProcessed += 1;

  // Top contributors (first page is conditional in the GitHub client).
  {
    const result = await ctx.github.listContributors(row.owner, row.name, {
      limit: CONTRIBUTOR_LIMIT,
    });
    if (!result.notModified) {
      await replaceMaintainers(
        ctx.pool,
        row.id,
        "contributor",
        result.contributors.map((contributor, index) => ({
          login: contributor.login,
          rank: index,
        })),
      );
      ctx.stats.contributors = result.contributors.length;
    }
  }

  await refreshMaintainers(ctx, row);

  // README summary only when no curated summary exists.
  const current = await getRepoById(ctx.pool, row.id);
  if (current !== null && (current.summary === null || current.summary.trim().length === 0)) {
    try {
      const readme = await ctx.github.getReadme(row.owner, row.name, { maxChars: 4000 });
      if (!readme.notModified && readme.file.content !== null) {
        const excerpt = readmeExcerpt(readme.file.content);
        if (excerpt !== null && (await setRepoSummary(ctx.pool, row.id, excerpt))) {
          ctx.stats.summaryUpdated = true;
        }
      }
    } catch (error) {
      if (!isNotFound(error)) {
        throw error;
      }
      ctx.stats.readmeMissing = true;
    }
  }

  if (listed) {
    await ctx.enqueue(
      "sync-issues",
      { repoId: row.id },
      { singletonKey: `sync-issues:${row.id}`, singletonSeconds: 3600 },
    );
  }
  await ctx.revalidate([`repo:${row.id}`, "home"], "sync-repo");
}
