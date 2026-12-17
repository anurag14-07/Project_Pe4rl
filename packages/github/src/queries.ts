/** GraphQL query constants. Field names verified against docs.github.com. */

const RATE_LIMIT_FIELDS = `
  rateLimit {
    limit
    remaining
    used
    resetAt
    cost
  }
`;

const REPOSITORY_BASE_FIELDS = `
  id
  fullDatabaseId
  name
  nameWithOwner
  owner {
    login
  }
  description
  isArchived
  isEmpty
  isFork
  visibility
  stargazerCount
  forkCount
  pushedAt
  createdAt
  updatedAt
  defaultBranchRef {
    name
  }
  primaryLanguage {
    name
  }
  licenseInfo {
    key
    name
    spdxId
  }
  repositoryTopics(first: 20) {
    nodes {
      topic {
        name
      }
    }
  }
  issues(states: [OPEN]) {
    totalCount
  }
`;

export const REPO_OVERVIEW_QUERY = `
query RepoOverview($owner: String!, $name: String!) {
  repository(owner: $owner, name: $name) {
    ${REPOSITORY_BASE_FIELDS}
    languages(first: 10, orderBy: { field: SIZE, direction: DESC }) {
      totalCount
      totalSize
      edges {
        size
        node {
          name
        }
      }
    }
  }
  ${RATE_LIMIT_FIELDS}
}
`;

export const ISSUES_PAGE_QUERY = `
query IssuesPage($owner: String!, $name: String!, $first: Int!, $after: String) {
  repository(owner: $owner, name: $name) {
    issues(first: $first, after: $after, states: [OPEN], orderBy: { field: UPDATED_AT, direction: DESC }) {
      nodes {
        id
        fullDatabaseId
        number
        title
        body
        state
        createdAt
        updatedAt
        author {
          login
        }
        labels(first: 50) {
          nodes {
            name
          }
        }
        comments {
          totalCount
        }
      }
      pageInfo {
        hasNextPage
        endCursor
      }
    }
  }
  ${RATE_LIMIT_FIELDS}
}
`;

export const USER_MERGED_PULL_REQUESTS_QUERY = `
query UserMergedPullRequests($login: String!, $first: Int!, $after: String) {
  user(login: $login) {
    pullRequests(first: $first, after: $after, states: [MERGED], orderBy: { field: UPDATED_AT, direction: DESC }) {
      nodes {
        id
        number
        title
        url
        mergedAt
        mergedBy {
          login
        }
        additions
        deletions
        changedFiles
        updatedAt
        author {
          login
        }
        repository {
          id
          fullDatabaseId
          databaseId
          nameWithOwner
          name
          owner {
            login
          }
        }
        closingIssuesReferences(first: 5) {
          nodes {
            number
            repository {
              nameWithOwner
            }
          }
        }
        files(first: 100) {
          nodes {
            path
          }
          pageInfo {
            hasNextPage
          }
        }
      }
      pageInfo {
        hasNextPage
        endCursor
      }
    }
  }
  ${RATE_LIMIT_FIELDS}
}
`;

export const BATCH_REPO_STATS_ALIAS_LIMIT = 50;

/** Builds an aliased node(id:) query for one batch, capped by the caller. */
export function buildBatchRepoStatsQuery(aliasCount: number): string {
  const variableDeclarations = Array.from(
    { length: aliasCount },
    (_, index) => `$id${index}: ID!`,
  ).join(", ");
  const aliases = Array.from(
    { length: aliasCount },
    (_, index) =>
      `  r${index}: node(id: $id${index}) {
    ... on Repository {
      ${REPOSITORY_BASE_FIELDS}
    }
  }`,
  ).join("\n");
  return `
query BatchRepoStats(${variableDeclarations}) {
${aliases}
  ${RATE_LIMIT_FIELDS}
}
`;
}
