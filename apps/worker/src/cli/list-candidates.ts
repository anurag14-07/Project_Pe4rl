import { listCandidates, type RepoStatus } from "../store";
import { createCliRuntime, parseFlag } from "./runtime";

const REPO_STATUSES: readonly RepoStatus[] = ["hidden", "listed", "removed"];
const statusRaw = parseFlag(process.argv.slice(2), "status") ?? "hidden";
const status = (REPO_STATUSES as readonly string[]).includes(statusRaw)
  ? (statusRaw as RepoStatus)
  : null;
if (status === null) {
  console.error("--status must be hidden, listed, or removed");
  process.exit(2);
}
const limitRaw = Number(parseFlag(process.argv.slice(2), "limit") ?? "50");
const limit = Number.isInteger(limitRaw) && limitRaw >= 1 && limitRaw <= 500 ? limitRaw : 50;

const runtime = createCliRuntime();
try {
  const rows = await listCandidates(runtime.handle.pool, status, limit);
  if (rows.length === 0) {
    console.log(`candidates (${status}): none`);
  }
  for (const row of rows) {
    console.log(
      `${row.fullName}\t${row.status}\treview=${row.reviewState}\tgate=${row.qualityGateStatus}\tapprovedAt=${row.approvedAt?.toISOString() ?? "-"}${row.reviewedAt !== null ? `\treviewedAt=${row.reviewedAt.toISOString()}` : ""}${row.reviewDeferredUntil !== null ? `\tdeferredUntil=${row.reviewDeferredUntil.toISOString()}` : ""}${row.reviewReason !== null ? `\treason=${JSON.stringify(row.reviewReason)}` : ""}\tevidence=${JSON.stringify(row.discoveryEvidence)}\tstars=${row.stars}\tforks=${row.forks}\topenIssues=${row.openIssuesCount}\tlicense=${row.licenseSpdx ?? "-"}\tpushed=${row.pushedAt?.toISOString() ?? "-"}\tid=${row.id}`,
    );
  }
} finally {
  await runtime.close();
}
