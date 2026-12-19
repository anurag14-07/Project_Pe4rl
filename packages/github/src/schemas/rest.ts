import { z } from "zod";

/** REST IDs are JSON numbers; convert only safe integers to bigint. */
export const restIdSchema = z
  .number()
  .int()
  .nonnegative()
  .refine((value) => Number.isSafeInteger(value), {
    message: "GitHub REST id must be a safe integer (cannot lose precision)",
  })
  .transform((value) => BigInt(value));

export const isoDateSchema = z
  .string()
  .refine((value) => !Number.isNaN(Date.parse(value)), { message: "Invalid ISO date" })
  .transform((value) => new Date(value));

const nonNegativeIntSchema = z.number().int().nonnegative();
const positiveIntSchema = z.number().int().positive();

const restLicenseSchema = z.object({
  key: z.string().optional(),
  name: z.string().optional(),
  spdx_id: z.string().nullable(),
});

export const restRepoSchema = z.object({
  id: restIdSchema,
  node_id: z.string(),
  name: z.string(),
  full_name: z.string(),
  owner: z.object({ login: z.string() }),
  description: z.string().nullable(),
  language: z.string().nullable().default(null),
  topics: z.array(z.string()).default([]),
  license: restLicenseSchema.nullable().default(null),
  stargazers_count: nonNegativeIntSchema,
  forks_count: nonNegativeIntSchema,
  open_issues_count: nonNegativeIntSchema,
  pushed_at: isoDateSchema.nullable().default(null),
  created_at: isoDateSchema,
  updated_at: isoDateSchema,
  default_branch: z.string(),
  archived: z.boolean(),
  fork: z.boolean(),
  visibility: z.string().default("public"),
  size: nonNegativeIntSchema.default(0),
});

export const restContributorSchema = z.object({
  id: restIdSchema,
  node_id: z.string(),
  login: z.string(),
  contributions: nonNegativeIntSchema,
  avatar_url: z.string().nullable().default(null),
  html_url: z.string().nullable().default(null),
});

export const restContributorsSchema = z.array(restContributorSchema);

export const restFileSchema = z.object({
  type: z.string(),
  encoding: z.string().optional(),
  content: z.string().optional(),
  name: z.string(),
  path: z.string(),
  sha: z.string(),
  size: nonNegativeIntSchema,
  html_url: z.string().nullable().default(null),
  download_url: z.string().nullable().default(null),
});

export const restContentSchema = z.union([restFileSchema, z.array(restFileSchema)]);

export const restLabelSchema = z.union([z.string(), z.object({ name: z.string() })]);

export const restIssueSchema = z.object({
  id: restIdSchema,
  node_id: z.string(),
  number: positiveIntSchema,
  title: z.string(),
  body: z.string().nullable().default(null),
  state: z.enum(["open", "closed"]),
  labels: z.array(restLabelSchema).default([]),
  comments: nonNegativeIntSchema,
  user: z.object({ login: z.string() }).nullable(),
  created_at: isoDateSchema,
  updated_at: isoDateSchema,
  pull_request: z.record(z.string(), z.unknown()).optional(),
});

export const restIssuesSchema = z.array(restIssueSchema);

export const restSearchRepositoriesSchema = z.object({
  total_count: nonNegativeIntSchema,
  incomplete_results: z.boolean(),
  items: z.array(restRepoSchema),
});

export const restErrorSchema = z
  .object({
    message: z.string(),
    documentation_url: z.string().optional(),
    status: z.union([z.string(), z.number()]).optional(),
  })
  .catchall(z.unknown());

/** GET /repos/{owner}/{repo}/pulls/{pull_number} subset used by detect-reversals. */
export const restPullRequestStateSchema = z.object({
  number: positiveIntSchema,
  node_id: z.string(),
  html_url: z.string(),
  state: z.enum(["open", "closed"]),
  merged: z.boolean(),
  merged_at: isoDateSchema.nullable(),
});

/** GET /repos/{owner}/{repo}/issues/{issue_number} subset used by detect-reversals. */
export const restIssueStateSchema = z.object({
  number: positiveIntSchema,
  state: z.enum(["open", "closed"]),
  state_reason: z.string().nullable().optional(),
});

const restTimelineSourceIssueSchema = z.object({
  number: positiveIntSchema,
  title: z.string(),
  body: z.string().nullable().optional(),
  html_url: z.string(),
  repository: z.object({ full_name: z.string() }).optional(),
  pull_request: z
    .object({
      merged_at: isoDateSchema.nullable(),
      html_url: z.string().nullable().optional(),
    })
    .optional(),
});

/** GET /repos/{owner}/{repo}/issues/{issue_number}/timeline normalized subset. */
export const restTimelineEventSchema = z.object({
  event: z.string(),
  source: z
    .object({
      type: z.string().optional(),
      issue: restTimelineSourceIssueSchema.optional(),
    })
    .optional(),
});

export const restTimelineSchema = z.array(restTimelineEventSchema);

export type RestRepo = z.output<typeof restRepoSchema>;
export type RestContributor = z.output<typeof restContributorSchema>;
export type RestFile = z.output<typeof restFileSchema>;
export type RestIssue = z.output<typeof restIssueSchema>;
export type RestSearchRepositories = z.output<typeof restSearchRepositoriesSchema>;
export type RestPullRequestState = z.output<typeof restPullRequestStateSchema>;
export type RestIssueState = z.output<typeof restIssueStateSchema>;
export type RestTimelineEvent = z.output<typeof restTimelineEventSchema>;
