import { z } from "zod";
import { isoDateSchema } from "./rest";

/** GraphQL BigInt scalar values are serialized as strings. */
export const gqlBigIntSchema = z
  .string()
  .regex(/^-?\d+$/, { message: "Expected a BigInt string" })
  .transform((value) => BigInt(value));

const gqlIntSchema = z.number().int();
const gqlNonNegativeIntSchema = gqlIntSchema.nonnegative();

export const gqlRateLimitSchema = z.object({
  limit: gqlNonNegativeIntSchema,
  remaining: gqlNonNegativeIntSchema,
  used: gqlNonNegativeIntSchema,
  resetAt: isoDateSchema,
  cost: gqlNonNegativeIntSchema,
});

export const gqlErrorSchema = z.object({
  message: z.string(),
  type: z.string().nullable().optional(),
  path: z
    .array(z.union([z.string(), z.number(), z.null()]))
    .nullable()
    .optional(),
});

export const gqlEnvelopeSchema = z.object({
  data: z.unknown().optional(),
  errors: z.array(gqlErrorSchema).optional(),
});

export const gqlPageInfoSchema = z.object({
  hasNextPage: z.boolean(),
  endCursor: z.string().nullable(),
});

export const gqlLicenseSchema = z.object({
  key: z.string(),
  name: z.string(),
  spdxId: z.string().nullable(),
});

export const gqlRepositoryBaseSchema = z.object({
  id: z.string(),
  fullDatabaseId: gqlBigIntSchema,
  name: z.string(),
  nameWithOwner: z.string(),
  owner: z.object({ login: z.string() }),
  description: z.string().nullable(),
  isArchived: z.boolean(),
  isEmpty: z.boolean(),
  isFork: z.boolean(),
  visibility: z.string(),
  stargazerCount: gqlNonNegativeIntSchema,
  forkCount: gqlNonNegativeIntSchema,
  pushedAt: isoDateSchema.nullable(),
  createdAt: isoDateSchema,
  updatedAt: isoDateSchema,
  defaultBranchRef: z.object({ name: z.string() }).nullable(),
  primaryLanguage: z.object({ name: z.string() }).nullable(),
  licenseInfo: gqlLicenseSchema.nullable(),
  repositoryTopics: z.object({
    nodes: z.array(z.object({ topic: z.object({ name: z.string() }) }).nullable()),
  }),
  issues: z.object({ totalCount: gqlNonNegativeIntSchema }),
});

export const gqlLanguageEdgeSchema = z
  .object({
    size: gqlNonNegativeIntSchema,
    node: z.object({ name: z.string() }),
  })
  .nullable();

export const gqlLanguagesSchema = z.object({
  totalCount: gqlNonNegativeIntSchema,
  totalSize: gqlNonNegativeIntSchema,
  edges: z.array(gqlLanguageEdgeSchema),
});

export const gqlRepoOverviewRepositorySchema = gqlRepositoryBaseSchema.extend({
  languages: gqlLanguagesSchema,
});

export const gqlRepoOverviewDataSchema = z.object({
  repository: gqlRepoOverviewRepositorySchema.nullable(),
  rateLimit: gqlRateLimitSchema,
});

export const gqlRepoOverviewResponseSchema = gqlEnvelopeSchema.extend({
  data: gqlRepoOverviewDataSchema.nullable().optional(),
});

export const gqlIssueSchema = z.object({
  id: z.string(),
  fullDatabaseId: gqlBigIntSchema,
  number: gqlIntSchema.positive(),
  title: z.string(),
  body: z.string().nullable(),
  state: z.enum(["OPEN", "CLOSED"]),
  createdAt: isoDateSchema,
  updatedAt: isoDateSchema,
  author: z.object({ login: z.string() }).nullable(),
  labels: z.object({
    nodes: z.array(z.object({ name: z.string() }).nullable()),
  }),
  comments: z.object({ totalCount: gqlNonNegativeIntSchema }),
});

export const gqlIssuesConnectionSchema = z.object({
  nodes: z.array(gqlIssueSchema.nullable()),
  pageInfo: gqlPageInfoSchema,
});

export const gqlIssuesPageDataSchema = z.object({
  repository: z.object({ issues: gqlIssuesConnectionSchema }).nullable(),
  rateLimit: gqlRateLimitSchema,
});

export const gqlIssuesPageResponseSchema = gqlEnvelopeSchema.extend({
  data: gqlIssuesPageDataSchema.nullable().optional(),
});

export const gqlMergedPrRepositorySchema = z.object({
  id: z.string(),
  fullDatabaseId: gqlBigIntSchema,
  databaseId: gqlIntSchema.nullable(),
  nameWithOwner: z.string(),
  name: z.string(),
  owner: z.object({ login: z.string() }),
});

export const gqlClosingIssueRefSchema = z.object({
  number: gqlIntSchema.positive(),
  repository: z.object({ nameWithOwner: z.string() }).nullable(),
});

export const gqlPullRequestFileSchema = z.object({
  path: z.string(),
});

export const gqlMergedPrSchema = z.object({
  id: z.string(),
  number: gqlIntSchema.positive(),
  title: z.string(),
  url: z.string(),
  mergedAt: isoDateSchema,
  mergedBy: z.object({ login: z.string() }).nullable(),
  additions: gqlNonNegativeIntSchema,
  deletions: gqlNonNegativeIntSchema,
  changedFiles: gqlNonNegativeIntSchema,
  updatedAt: isoDateSchema,
  author: z.object({ login: z.string() }).nullable(),
  repository: gqlMergedPrRepositorySchema,
  closingIssuesReferences: z.object({
    nodes: z.array(gqlClosingIssueRefSchema.nullable()),
  }),
  files: z.object({
    nodes: z.array(gqlPullRequestFileSchema.nullable()),
    pageInfo: z.object({ hasNextPage: z.boolean() }),
  }),
});

export const gqlUserMergedPrsDataSchema = z.object({
  user: z
    .object({
      pullRequests: z.object({
        nodes: z.array(gqlMergedPrSchema.nullable()),
        pageInfo: gqlPageInfoSchema,
      }),
    })
    .nullable(),
  rateLimit: gqlRateLimitSchema,
});

export const gqlUserMergedPrsResponseSchema = gqlEnvelopeSchema.extend({
  data: gqlUserMergedPrsDataSchema.nullable().optional(),
});

export const gqlBatchEnvelopeDataSchema = z
  .object({
    rateLimit: gqlRateLimitSchema,
  })
  .catchall(z.unknown());

export const gqlBatchResponseSchema = gqlEnvelopeSchema.extend({
  data: gqlBatchEnvelopeDataSchema.nullable().optional(),
});

export type GqlRateLimit = z.output<typeof gqlRateLimitSchema>;
export type GqlError = z.output<typeof gqlErrorSchema>;
export type GqlRepositoryBase = z.output<typeof gqlRepositoryBaseSchema>;
export type GqlRepoOverviewRepository = z.output<typeof gqlRepoOverviewRepositorySchema>;
export type GqlIssue = z.output<typeof gqlIssueSchema>;
export type GqlMergedPr = z.output<typeof gqlMergedPrSchema>;
export type GqlRepoOverviewData = z.output<typeof gqlRepoOverviewDataSchema>;
export type GqlIssuesPageData = z.output<typeof gqlIssuesPageDataSchema>;
export type GqlUserMergedPrsData = z.output<typeof gqlUserMergedPrsDataSchema>;
