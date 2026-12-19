import type { RepoFacts } from "@osquest/github";
import { GitHubCallError } from "../github-port";
import {
  getRepoByFullName,
  getRepoById,
  promoteRepoToListed,
  type RepoStatus,
  setRepoStatus,
  upsertRepoFacts,
} from "../store";
import { createCliRuntime, freshGitHubPort, hasFlag } from "./runtime";

const argv = process.argv.slice(2);
const positional = argv.filter((arg) => !arg.startsWith("--"));
const fullName = positional[0];

if (fullName === undefined || !/^[^/\s]+\/[^/\s]+$/.test(fullName)) {
  console.error("Usage: pnpm worker:add-repo owner/name [--listed|--hidden]");
  process.exit(2);
}

const wantsHidden = hasFlag(argv, "hidden");
const insertStatus: RepoStatus = wantsHidden ? "hidden" : "listed";
const runtime = createCliRuntime();

try {
  const existing = await getRepoByFullName(runtime.handle.pool, fullName);
  let repoId: string;

  if (existing !== null) {
    repoId = existing.id;
    if (existing.reviewState === "dismissed") {
      throw new Error(
        "repository is dismissed; use the admin review override instead of CLI add-repo",
      );
    }
    if (existing.status === "removed") {
      console.log(
        `add-repo ${fullName}: existing row is removed (review=${existing.reviewState}); re-listing as ${insertStatus}`,
      );
      await setRepoStatus(
        runtime.handle.pool,
        existing.id,
        insertStatus === "listed" ? "hidden" : insertStatus,
      );
      if (insertStatus === "listed") {
        await promoteRepoToListed(runtime.handle.pool, existing.id, new Date());
      }
    } else if (insertStatus === "listed" && existing.status !== "listed") {
      await promoteRepoToListed(runtime.handle.pool, existing.id, new Date());
      console.log(
        `add-repo ${fullName}: promoted hidden -> listed (review=${existing.reviewState} -> approved)`,
      );
    } else {
      console.log(
        `add-repo ${fullName}: already status=${existing.status} review=${existing.reviewState}; keeping state (never downgrades listed)`,
      );
    }
  } else {
    const [owner, name] = fullName.split("/", 2) as [string, string];
    const fresh = freshGitHubPort();
    let facts: RepoFacts;
    try {
      const result = await fresh.getRepo(owner, name);
      if (result.notModified) {
        throw new Error("Unexpected 304 for a repo with no database row");
      }
      facts = result.repo;
    } catch (error) {
      if (error instanceof GitHubCallError) {
        console.error(`add-repo ${fullName}: GitHub lookup failed (${error.kind})`);
        process.exitCode = 1;
        throw error;
      }
      throw error;
    }
    const upserted = await upsertRepoFacts(runtime.handle.pool, facts, { insertStatus });
    repoId = upserted.row.id;
    console.log(
      `add-repo ${fullName}: inserted as ${insertStatus}${upserted.row.fullName.toLowerCase() !== fullName.toLowerCase() ? ` (renamed from ${fullName})` : ""}`,
    );
  }

  await runtime.runner.run("sync-repo", { repoId }, `cli-add-repo-${repoId}`);
  const finalRow = await getRepoById(runtime.handle.pool, repoId);
  if (finalRow !== null) {
    console.log(
      `add-repo ${finalRow.fullName}: status=${finalRow.status} review=${finalRow.reviewState} gate=${finalRow.qualityGateStatus} repoId=${finalRow.id} stars=${finalRow.stars} openIssues=${finalRow.openIssuesCount}${finalRow.reviewDeferredUntil !== null ? ` deferredUntil=${finalRow.reviewDeferredUntil.toISOString()}` : ""}${finalRow.reviewReason !== null ? ` reviewReason=${JSON.stringify(finalRow.reviewReason)}` : ""}`,
    );
  }
} catch (error) {
  if (process.exitCode === undefined) {
    console.error(
      `add-repo ${fullName}: failed: ${error instanceof Error ? error.message : String(error)}`,
    );
    process.exitCode = 1;
  }
} finally {
  await runtime.close();
}
