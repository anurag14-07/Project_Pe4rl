import type { JobName } from "../payloads";
import type { JobHandler } from "../runner";
import { discoverReposHandler } from "./discover-repos";
import { recomputeTrendingHandler } from "./recompute-trending";
import { refreshLeaderboardsHandler } from "./refresh-leaderboards";
import { revalidateWebHandler } from "./revalidate-web";
import { scheduleSyncHandler } from "./schedule-sync";
import { snapshotStarsHandler } from "./snapshot-stars";
import { syncIssuesHandler } from "./sync-issues";
import { syncRepoHandler } from "./sync-repo";

export const JOB_HANDLERS: Readonly<Record<JobName, JobHandler>> = Object.freeze({
  "discover-repos": discoverReposHandler as JobHandler<"discover-repos">,
  "sync-repo": syncRepoHandler as JobHandler<"sync-repo">,
  "sync-issues": syncIssuesHandler as JobHandler<"sync-issues">,
  "schedule-sync": scheduleSyncHandler as JobHandler<"schedule-sync">,
  "snapshot-stars": snapshotStarsHandler as JobHandler<"snapshot-stars">,
  "recompute-trending": recomputeTrendingHandler as JobHandler<"recompute-trending">,
  "refresh-leaderboards": refreshLeaderboardsHandler as JobHandler<"refresh-leaderboards">,
  "revalidate-web": revalidateWebHandler as JobHandler<"revalidate-web">,
});
