import { z } from "zod";

export const JOB_NAMES = [
  "discover-repos",
  "process-discovery-requests",
  "sync-repo",
  "sync-issues",
  "schedule-sync",
  "snapshot-stars",
  "recompute-trending",
  "refresh-leaderboards",
  "revalidate-web",
  "rerate-issues",
  "rate-ai",
  "verify-claims",
  "detect-reversals",
  "expire-claims",
  "check-submissions",
  "send-emails",
  "evaluate-decorations",
] as const;

export type JobName = (typeof JOB_NAMES)[number];

export function isJobName(value: string): value is JobName {
  return (JOB_NAMES as readonly string[]).includes(value);
}

const uuidSchema = z.string().uuid();

export const discoverReposPayloadSchema = z
  .object({
    queries: z.array(z.string().trim().min(1).max(256)).max(12).optional(),
    maxPagesPerQuery: z.number().int().min(1).max(10).optional(),
    perPage: z.number().int().min(1).max(100).optional(),
  })
  .strict();
export type DiscoverReposPayload = z.infer<typeof discoverReposPayloadSchema>;

export const processDiscoveryRequestsPayloadSchema = z
  .object({
    limit: z.number().int().min(1).max(10).optional(),
  })
  .strict();
export type ProcessDiscoveryRequestsPayload = z.infer<typeof processDiscoveryRequestsPayloadSchema>;

export const repoJobPayloadSchema = z.object({ repoId: uuidSchema }).strict();
export type RepoJobPayload = z.infer<typeof repoJobPayloadSchema>;

export const scheduleSyncPayloadSchema = z
  .object({
    batchLimit: z.number().int().min(1).max(1000).optional(),
  })
  .strict();
export type ScheduleSyncPayload = z.infer<typeof scheduleSyncPayloadSchema>;

export const emptyPayloadSchema = z.object({}).strict();
export type EmptyPayload = z.infer<typeof emptyPayloadSchema>;

export const syncIssuesPayloadSchema = z
  .object({
    repoId: uuidSchema,
    maxPages: z.number().int().min(1).max(100).optional(),
    pageSize: z.number().int().min(1).max(100).optional(),
  })
  .strict();
export type SyncIssuesPayload = z.infer<typeof syncIssuesPayloadSchema>;

export const REVALIDATE_WEB_MAX_TAGS = 20;

export const revalidateWebPayloadSchema = z
  .object({
    tags: z.array(z.string().trim().min(1).max(128)).min(1).max(REVALIDATE_WEB_MAX_TAGS),
    reason: z.string().trim().min(1).max(64).optional(),
  })
  .strict();
export type RevalidateWebPayload = z.infer<typeof revalidateWebPayloadSchema>;

export const rerateIssuesPayloadSchema = z
  .object({
    batchSize: z.number().int().min(1).max(1000).optional(),
  })
  .strict();
export type RerateIssuesPayload = z.infer<typeof rerateIssuesPayloadSchema>;

export const rateAiPayloadSchema = z
  .object({
    repoId: uuidSchema.optional(),
    limit: z.number().int().min(1).max(10000).optional(),
    dryRun: z.boolean().optional(),
  })
  .strict();
export type RateAiPayload = z.infer<typeof rateAiPayloadSchema>;

export const verifyClaimsPayloadSchema = z
  .object({
    fastLane: z.boolean().optional(),
    limit: z.number().int().min(1).max(500).optional(),
  })
  .strict();
export type VerifyClaimsPayload = z.infer<typeof verifyClaimsPayloadSchema>;

export const detectReversalsPayloadSchema = z
  .object({
    limit: z.number().int().min(1).max(500).optional(),
  })
  .strict();
export type DetectReversalsPayload = z.infer<typeof detectReversalsPayloadSchema>;

export const checkSubmissionsPayloadSchema = z
  .object({
    limit: z.number().int().min(1).max(100).optional(),
  })
  .strict();
export type CheckSubmissionsPayload = z.infer<typeof checkSubmissionsPayloadSchema>;

export const sendEmailsPayloadSchema = z
  .object({
    limit: z.number().int().min(1).max(200).optional(),
  })
  .strict();
export type SendEmailsPayload = z.infer<typeof sendEmailsPayloadSchema>;

export const evaluateDecorationsPayloadSchema = z
  .object({
    userId: uuidSchema.optional(),
    batchSize: z.number().int().min(1).max(1000).optional(),
  })
  .strict();
export type EvaluateDecorationsPayload = z.infer<typeof evaluateDecorationsPayloadSchema>;

export const jobPayloadSchemas = {
  "discover-repos": discoverReposPayloadSchema,
  "process-discovery-requests": processDiscoveryRequestsPayloadSchema,
  "sync-repo": repoJobPayloadSchema,
  "sync-issues": syncIssuesPayloadSchema,
  "schedule-sync": scheduleSyncPayloadSchema,
  "snapshot-stars": emptyPayloadSchema,
  "recompute-trending": emptyPayloadSchema,
  "refresh-leaderboards": emptyPayloadSchema,
  "revalidate-web": revalidateWebPayloadSchema,
  "rerate-issues": rerateIssuesPayloadSchema,
  "rate-ai": rateAiPayloadSchema,
  "verify-claims": verifyClaimsPayloadSchema,
  "detect-reversals": detectReversalsPayloadSchema,
  "expire-claims": emptyPayloadSchema,
  "check-submissions": checkSubmissionsPayloadSchema,
  "send-emails": sendEmailsPayloadSchema,
  "evaluate-decorations": evaluateDecorationsPayloadSchema,
} as const;

export type JobPayload<TName extends JobName = JobName> = z.infer<
  (typeof jobPayloadSchemas)[TName]
>;

export function parseJobPayload<TName extends JobName>(
  name: TName,
  data: unknown,
): JobPayload<TName> {
  const result = jobPayloadSchemas[name].safeParse(data ?? {});
  if (!result.success) {
    throw new Error(
      `Invalid payload for job ${name}: ${result.error.issues[0]?.message ?? "invalid"}`,
    );
  }
  return result.data as JobPayload<TName>;
}
