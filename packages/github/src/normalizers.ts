import { countMentionedFiles } from "./mentioned-files";
import type {
  GqlIssue,
  GqlMergedPr,
  GqlRepoOverviewRepository,
  GqlRepositoryBase,
} from "./schemas/graphql";
import type { RestContributor, RestFile, RestIssue, RestRepo } from "./schemas/rest";
import type {
  ClosingIssueRef,
  ContributorFacts,
  DirectoryEntryFacts,
  FileFacts,
  IssueFacts,
  MergedPrFacts,
  RepoFacts,
  RepoLanguageFacts,
  TestsTouched,
} from "./types";

export const BODY_EXCERPT_MAX_CHARS = 2_000;

/** Truncates an issue/PR body for storage; null stays null. */
export function truncateBody(
  body: string | null,
  maxChars = BODY_EXCERPT_MAX_CHARS,
): string | null {
  if (body === null) {
    return null;
  }
  if (body.length <= maxChars) {
    return body;
  }
  return body.slice(0, maxChars);
}

export function normalizeRestRepo(raw: RestRepo): RepoFacts {
  return {
    githubId: raw.id,
    nodeId: raw.node_id,
    owner: raw.owner.login,
    name: raw.name,
    fullName: raw.full_name,
    description: raw.description,
    primaryLanguage: raw.language,
    topics: [...raw.topics],
    licenseSpdx: raw.license?.spdx_id ?? null,
    stars: raw.stargazers_count,
    forks: raw.forks_count,
    openIssuesCount: raw.open_issues_count,
    pushedAt: raw.pushed_at,
    createdAt: raw.created_at,
    updatedAt: raw.updated_at,
    defaultBranch: raw.default_branch,
    isArchived: raw.archived,
    isFork: raw.fork,
    isEmpty: raw.size === 0,
    visibility: raw.visibility,
  };
}

function labelName(label: string | { readonly name: string }): string {
  return typeof label === "string" ? label : label.name;
}

export function normalizeRestIssue(raw: RestIssue): IssueFacts {
  const mentionedFilesCount = countMentionedFiles(raw.body);
  return {
    githubId: raw.id,
    nodeId: raw.node_id,
    number: raw.number,
    title: raw.title,
    bodyExcerpt: truncateBody(raw.body),
    mentionedFilesCount,
    state: raw.state,
    labels: raw.labels.map(labelName),
    commentsCount: raw.comments,
    authorLogin: raw.user?.login ?? null,
    githubCreatedAt: raw.created_at,
    githubUpdatedAt: raw.updated_at,
  };
}

export function normalizeRestContributor(raw: RestContributor): ContributorFacts {
  return {
    githubId: raw.id,
    nodeId: raw.node_id,
    login: raw.login,
    contributions: raw.contributions,
    avatarUrl: raw.avatar_url,
    htmlUrl: raw.html_url,
  };
}

export function normalizeGraphqlRepo(raw: GqlRepositoryBase): RepoFacts {
  return {
    githubId: raw.fullDatabaseId,
    nodeId: raw.id,
    owner: raw.owner.login,
    name: raw.name,
    fullName: raw.nameWithOwner,
    description: raw.description,
    primaryLanguage: raw.primaryLanguage?.name ?? null,
    topics: raw.repositoryTopics.nodes
      .filter((node): node is NonNullable<typeof node> => node !== null)
      .map((node) => node.topic.name),
    licenseSpdx: raw.licenseInfo?.spdxId ?? null,
    stars: raw.stargazerCount,
    forks: raw.forkCount,
    openIssuesCount: raw.issues.totalCount,
    pushedAt: raw.pushedAt,
    createdAt: raw.createdAt,
    updatedAt: raw.updatedAt,
    defaultBranch: raw.defaultBranchRef?.name ?? "main",
    isArchived: raw.isArchived,
    isFork: raw.isFork,
    isEmpty: raw.isEmpty,
    visibility: raw.visibility.toLowerCase(),
  };
}

export function normalizeGraphqlLanguages(raw: GqlRepoOverviewRepository): RepoLanguageFacts[] {
  return raw.languages.edges
    .filter((edge): edge is NonNullable<typeof edge> => edge !== null)
    .map((edge) => ({ name: edge.node.name, sizeBytes: edge.size, color: null }));
}

export function normalizeGraphqlIssue(raw: GqlIssue): IssueFacts {
  const mentionedFilesCount = countMentionedFiles(raw.body);
  return {
    githubId: raw.fullDatabaseId,
    nodeId: raw.id,
    number: raw.number,
    title: raw.title,
    bodyExcerpt: truncateBody(raw.body),
    mentionedFilesCount,
    state: raw.state === "OPEN" ? "open" : "closed",
    labels: raw.labels.nodes
      .filter((node): node is NonNullable<typeof node> => node !== null)
      .map((node) => node.name),
    commentsCount: raw.comments.totalCount,
    authorLogin: raw.author?.login ?? null,
    githubCreatedAt: raw.createdAt,
    githubUpdatedAt: raw.updatedAt,
  };
}

export function normalizeGraphqlMergedPr(raw: GqlMergedPr): MergedPrFacts {
  const fileNodes = raw.files.nodes.filter(
    (node): node is NonNullable<typeof node> => node !== null,
  );
  const closingIssues: ClosingIssueRef[] = raw.closingIssuesReferences.nodes
    .filter((node): node is NonNullable<typeof node> => node !== null)
    .map((node) => ({
      number: node.number,
      repoFullName: node.repository?.nameWithOwner ?? null,
    }));
  const filesTruncated = raw.files.pageInfo.hasNextPage;
  return {
    nodeId: raw.id,
    number: raw.number,
    title: raw.title,
    url: raw.url,
    authorLogin: raw.author?.login ?? null,
    mergedAt: raw.mergedAt,
    mergedByLogin: raw.mergedBy?.login ?? null,
    additions: raw.additions,
    deletions: raw.deletions,
    changedFiles: raw.changedFiles,
    repository: {
      githubId: raw.repository.fullDatabaseId,
      nodeId: raw.repository.id,
      databaseId: raw.repository.databaseId,
      fullName: raw.repository.nameWithOwner,
      ownerLogin: raw.repository.owner.login,
      name: raw.repository.name,
    },
    closingIssues,
    testsTouched: classifyTestsTouched(
      fileNodes.map((node) => node.path),
      filesTruncated,
    ),
    filesTruncated,
    updatedAt: raw.updatedAt,
  };
}

function decodeFileContent(
  raw: RestFile,
  maxChars: number | undefined,
): {
  readonly text: string | null;
  readonly truncated: boolean;
} {
  let text: string | null = null;
  let truncated = false;
  if (raw.encoding === "base64" && typeof raw.content === "string") {
    text = Buffer.from(raw.content, "base64").toString("utf8");
  } else if (raw.encoding === "utf-8" && typeof raw.content === "string") {
    text = raw.content;
  } else if (raw.encoding === "none") {
    truncated = true;
  } else if (raw.encoding === "base64" && raw.content === undefined) {
    truncated = true;
  }
  if (text !== null && maxChars !== undefined && text.length > maxChars) {
    return { text: text.slice(0, maxChars), truncated: true };
  }
  return { text, truncated };
}

export function normalizeRestFile(raw: RestFile, maxChars?: number): FileFacts {
  const decoded = decodeFileContent(raw, maxChars);
  return {
    path: raw.path,
    name: raw.name,
    sha: raw.sha,
    size: raw.size,
    encoding: raw.encoding ?? "unknown",
    content: decoded.text,
    truncated: decoded.truncated,
    htmlUrl: raw.html_url,
    downloadUrl: raw.download_url,
  };
}

export function normalizeRestDirectory(entries: readonly RestFile[]): DirectoryEntryFacts[] {
  return entries.map((entry) => ({
    path: entry.path,
    name: entry.name,
    sha: entry.sha,
    size: entry.size,
    type: entry.type,
  }));
}

const TEST_PATH_PATTERNS: readonly RegExp[] = [
  /(^|\/)(__tests__|tests?|specs?)\//i,
  /(^|\/)test_[^/]+$/i,
  /\.(test|spec)\.[^/]+$/i,
  /_(test|spec)\.[^/]+$/i,
  /(^|\/)(test|spec)\.[^/]+$/i,
];

/** Returns true when a repository-relative path looks like a test file. */
export function isTestPath(filePath: string): boolean {
  return TEST_PATH_PATTERNS.some((pattern) => pattern.test(filePath));
}

/**
 * "yes" when any fetched path matches; "no" only when the complete file list
 * was fetched and none match; "unknown" when the list was truncated. Consumers
 * MUST treat "unknown" as false (no test bonus).
 */
export function classifyTestsTouched(
  filePaths: readonly string[],
  filesTruncated: boolean,
): TestsTouched {
  if (filePaths.some(isTestPath)) {
    return "yes";
  }
  return filesTruncated ? "unknown" : "no";
}
