import type { JobName } from "../payloads";
import type { JobHandler } from "../runner";
import { checkSubmissionsHandler } from "./check-submissions";
import { detectReversalsHandler } from "./detect-reversals";
import { discoverReposHandler } from "./discover-repos";
import { evaluateDecorationsHandler } from "./evaluate-decorations";
import { expireClaimsHandler } from "./expire-claims";
import { processDiscoveryRequestsHandler } from "./process-discovery-requests";
import { rateAiHandler } from "./rate-ai";
import { recomputeTrendingHandler } from "./recompute-trending";
import { refreshLeaderboardsHandler } from "./refresh-leaderboards";
import { rerateIssuesHandler } from "./rerate-issues";
import { revalidateWebHandler } from "./revalidate-web";
import { scheduleSyncHandler } from "./schedule-sync";
import { sendEmailsHandler } from "./send-emails";
import { snapshotStarsHandler } from "./snapshot-stars";
import { syncIssuesHandler } from "./sync-issues";
import { syncRepoHandler } from "./sync-repo";
import { verifyClaimsHandler } from "./verify-claims";

export const JOB_HANDLERS: Readonly<Record<JobName, JobHandler>> = Object.freeze({
  "discover-repos": discoverReposHandler as JobHandler<"discover-repos">,
  "process-discovery-requests":
    processDiscoveryRequestsHandler as JobHandler<"process-discovery-requests">,
  "sync-repo": syncRepoHandler as JobHandler<"sync-repo">,
  "sync-issues": syncIssuesHandler as JobHandler<"sync-issues">,
  "schedule-sync": scheduleSyncHandler as JobHandler<"schedule-sync">,
  "snapshot-stars": snapshotStarsHandler as JobHandler<"snapshot-stars">,
  "recompute-trending": recomputeTrendingHandler as JobHandler<"recompute-trending">,
  "refresh-leaderboards": refreshLeaderboardsHandler as JobHandler<"refresh-leaderboards">,
  "revalidate-web": revalidateWebHandler as JobHandler<"revalidate-web">,
  "rerate-issues": rerateIssuesHandler as JobHandler<"rerate-issues">,
  "rate-ai": rateAiHandler as JobHandler<"rate-ai">,
  "verify-claims": verifyClaimsHandler as JobHandler<"verify-claims">,
  "detect-reversals": detectReversalsHandler as JobHandler<"detect-reversals">,
  "expire-claims": expireClaimsHandler as JobHandler<"expire-claims">,
  "check-submissions": checkSubmissionsHandler as JobHandler<"check-submissions">,
  "send-emails": sendEmailsHandler as JobHandler<"send-emails">,
  "evaluate-decorations": evaluateDecorationsHandler as JobHandler<"evaluate-decorations">,
});
