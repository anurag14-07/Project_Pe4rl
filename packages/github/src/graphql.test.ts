import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { GraphqlApi, type GraphqlApiOptions } from "./graphql";
import { type FetchLike, GitHubHttp } from "./http";

function fixture(name: string): unknown {
  const raw = readFileSync(new URL(`./fixtures/graphql/${name}`, import.meta.url), "utf8");
  return JSON.parse(raw) as unknown;
}

function jsonResponse(
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): Response {
  const hasBody = status !== 204 && status !== 304;
  return new Response(hasBody ? JSON.stringify(body) : null, { status, headers });
}

interface RecordedCall {
  readonly url: string;
  readonly method: string;
  readonly headers: Headers;
  readonly body: string | undefined;
}

function setup(
  handler: (call: RecordedCall, index: number) => Promise<Response> | Response,
  options: {
    readonly tokens?: readonly string[];
    readonly maxBatchEstimatedCost?: number;
  } = {},
) {
  const calls: RecordedCall[] = [];
  const sleeps: number[] = [];
  const current = new Date("2026-12-17T00:00:00Z").getTime();
  const now = () => new Date(current);
  const fetch: FetchLike = async (input, init) => {
    const call: RecordedCall = {
      url: input,
      method: init?.method ?? "GET",
      headers: new Headers(init?.headers),
      body: typeof init?.body === "string" ? init.body : undefined,
    };
    calls.push(call);
    return handler(call, calls.length - 1);
  };
  const http = new GitHubHttp({
    tokens: options.tokens ?? ["fake-token-a"],
    fetch,
    now,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    random: () => 0.5,
  });
  const graphqlOptions: GraphqlApiOptions = {
    now,
    ...(options.maxBatchEstimatedCost !== undefined
      ? { maxBatchEstimatedCost: options.maxBatchEstimatedCost }
      : {}),
  };
  return { api: new GraphqlApi(http, graphqlOptions), calls, http, sleeps };
}

interface GraphqlRequestBody {
  readonly query: string;
  readonly variables: Record<string, unknown>;
}

function requestBody(call: RecordedCall | undefined): GraphqlRequestBody {
  if (call?.body === undefined) {
    throw new Error("Expected a request body");
  }
  return JSON.parse(call.body) as GraphqlRequestBody;
}

describe("repoOverview", () => {
  it("normalizes repository facts, languages, license and open issue count", async () => {
    const ctx = setup(() => jsonResponse(200, fixture("repo-overview.json")));
    const result = await ctx.api.repoOverview("octocat", "Hello-World");
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.repo.githubId).toBe(1296269n);
      expect(result.value.repo.nodeId).toBe("R_kgDOExample");
      expect(result.value.repo.owner).toBe("octocat");
      expect(result.value.repo.fullName).toBe("octocat/Hello-World");
      expect(result.value.repo.primaryLanguage).toBe("TypeScript");
      expect(result.value.repo.topics).toEqual(["cli", "open-source"]);
      expect(result.value.repo.licenseSpdx).toBe("MIT");
      expect(result.value.repo.stars).toBe(1520);
      expect(result.value.repo.forks).toBe(320);
      expect(result.value.repo.openIssuesCount).toBe(12);
      expect(result.value.repo.defaultBranch).toBe("main");
      expect(result.value.repo.visibility).toBe("public");
      expect(result.value.repo.isArchived).toBe(false);
      expect(result.value.repo.isEmpty).toBe(false);
      expect(result.value.languages).toEqual([
        { name: "TypeScript", sizeBytes: 8200, color: null },
        { name: "Shell", sizeBytes: 2600, color: null },
      ]);
      expect(result.value.licenseName).toBe("MIT License");
      expect(result.value.openIssueCount).toBe(12);
    }

    const call = ctx.calls[0];
    expect(call?.url).toBe("https://api.github.com/graphql");
    expect(call?.method).toBe("POST");
    expect(call?.headers.get("authorization")).toBe("Bearer fake-token-a");
    expect(call?.headers.get("x-github-api-version")).toBe("2022-11-28");
    const body = requestBody(call);
    expect(body.variables).toEqual({ owner: "octocat", name: "Hello-World" });
    expect(body.query).toContain("repository(owner: $owner, name: $name)");
    expect(body.query).toContain("fullDatabaseId");
    expect(body.query).toContain("languages(first: 10");
    expect(body.query).toContain("rateLimit");

    const snapshot = ctx.http.pool.snapshot(0, "graphql");
    expect(snapshot?.remaining).toBe(4999);
    expect(snapshot?.resetAt?.toISOString()).toBe("2026-12-17T01:00:00.000Z");
  });

  it("maps GraphQL RATE_LIMITED errors to rate_limited with the reset time", async () => {
    const ctx = setup(() =>
      jsonResponse(200, fixture("error-ratelimited.json"), {
        "x-github-request-id": "req-gql-limit",
      }),
    );
    const result = await ctx.api.repoOverview("octocat", "Hello-World");
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.kind).toBe("rate_limited");
      expect(result.error.retryable).toBe(true);
      expect(result.error.status).toBe(429);
      expect(result.error.requestId).toBe("req-gql-limit");
      if (result.error.kind === "rate_limited") {
        expect(result.error.resource).toBe("graphql");
        expect(result.error.resetAt.toISOString()).toBe("2026-12-17T01:00:00.000Z");
      }
    }
    expect(ctx.http.pool.snapshot(0, "graphql")?.remaining).toBe(0);
  });

  it("maps GraphQL NOT_FOUND, FORBIDDEN and schema-ish errors", async () => {
    const overview = fixture("repo-overview.json") as {
      readonly data: { readonly rateLimit: unknown };
    };
    const rateLimit = overview.data.rateLimit;

    const notFound = setup(() =>
      jsonResponse(200, {
        data: { repository: null, rateLimit },
        errors: [{ type: "NOT_FOUND", message: "Could not resolve to a Repository." }],
      }),
    );
    const notFoundResult = await notFound.api.repoOverview("ghost", "missing");
    expect(notFoundResult.ok).toBe(false);
    if (!notFoundResult.ok) {
      expect(notFoundResult.error.kind).toBe("not_found");
      expect(notFoundResult.error.retryable).toBe(false);
    }

    const forbidden = setup(() =>
      jsonResponse(200, {
        data: { repository: null, rateLimit },
        errors: [{ type: "FORBIDDEN", message: "Resource not accessible" }],
      }),
    );
    const forbiddenResult = await forbidden.api.repoOverview("octocat", "Hello-World");
    expect(forbiddenResult.ok).toBe(false);
    if (!forbiddenResult.ok) {
      expect(forbiddenResult.error.kind).toBe("forbidden");
      expect(forbiddenResult.error.status).toBe(403);
    }

    const schemaError = setup(() =>
      jsonResponse(200, {
        data: null,
        errors: [
          {
            message: "Field 'newField' doesn't exist on type 'Repository'",
          },
        ],
      }),
    );
    const schemaErrorResult = await schemaError.api.repoOverview("octocat", "Hello-World");
    expect(schemaErrorResult.ok).toBe(false);
    if (!schemaErrorResult.ok) {
      expect(schemaErrorResult.error.kind).toBe("schema_mismatch");
      if (schemaErrorResult.error.kind === "schema_mismatch") {
        expect(schemaErrorResult.error.issues.join(" ")).toContain("newField");
      }
    }

    const transient = setup(() =>
      jsonResponse(200, {
        data: null,
        errors: [{ type: "INTERNAL", message: "Something went wrong" }],
      }),
    );
    const transientResult = await transient.api.repoOverview("octocat", "Hello-World");
    expect(transientResult.ok).toBe(false);
    if (!transientResult.ok) {
      expect(transientResult.error.kind).toBe("transient");
      expect(transientResult.error.retryable).toBe(true);
      if (transientResult.error.kind === "transient") {
        expect(transientResult.error.causeCode).toBe("INTERNAL");
      }
    }
  });

  it("fails loudly with SchemaMismatch when the response shape changes", async () => {
    const overview = fixture("repo-overview.json") as {
      readonly data: { readonly rateLimit: unknown };
    };
    const ctx = setup(() =>
      jsonResponse(200, {
        data: {
          repository: { id: "R_kgDOExample" },
          rateLimit: overview.data.rateLimit,
        },
      }),
    );
    const result = await ctx.api.repoOverview("octocat", "Hello-World");
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.kind).toBe("schema_mismatch");
      expect(result.error.retryable).toBe(false);
      if (result.error.kind === "schema_mismatch") {
        expect(result.error.issues.join(" ")).toContain("repository");
      }
    }
  });
});

describe("issuesPage", () => {
  it("normalizes issues, labels, comments, null authors and cursor pagination", async () => {
    const ctx = setup(() => jsonResponse(200, fixture("issues-page.json")));
    const result = await ctx.api.issuesPage("octocat", "Hello-World", "cursor-1", {
      pageSize: 2,
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.hasNextPage).toBe(true);
      expect(result.value.nextCursor).toBe("cursor-issues-page-2");
      expect(result.value.issues).toHaveLength(2);
      const first = result.value.issues[0];
      expect(first?.githubId).toBe(9001n);
      expect(first?.nodeId).toBe("I_kwDOIssue101");
      expect(first?.number).toBe(101);
      expect(first?.state).toBe("open");
      expect(first?.labels).toEqual(["good first issue", "enhancement"]);
      expect(first?.commentsCount).toBe(3);
      expect(first?.authorLogin).toBe("alice");
      expect(first?.bodyExcerpt).toBe("It would help scripts if the CLI supported `--json`.");
      expect(first?.mentionedFilesCount).toBe(0);
      const second = result.value.issues[1];
      expect(second?.githubId).toBe(9003n);
      expect(second?.authorLogin).toBeNull();
      expect(second?.bodyExcerpt).toBeNull();
      expect(second?.mentionedFilesCount).toBe(0);
      expect(second?.labels).toEqual(["documentation"]);
    }
    const body = requestBody(ctx.calls[0]);
    expect(body.variables).toEqual({
      owner: "octocat",
      name: "Hello-World",
      first: 2,
      after: "cursor-1",
    });
    expect(body.query).toContain("orderBy: { field: UPDATED_AT, direction: DESC }");
  });

  it("truncates long issue bodies to the excerpt limit", async () => {
    const response = fixture("issues-page.json") as {
      data: {
        repository: { issues: { nodes: Array<{ body: string | null }> } };
      };
    };
    const firstNode = response.data.repository.issues.nodes[0];
    if (firstNode === undefined) {
      throw new Error("Fixture missing first issue");
    }
    firstNode.body = `${"x".repeat(2_100)}\nSee src/after-the-excerpt.ts`;
    const ctx = setup(() => jsonResponse(200, response));
    const result = await ctx.api.issuesPage("octocat", "Hello-World");
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.issues[0]?.bodyExcerpt?.length).toBe(2_000);
      expect(result.value.issues[0]?.bodyExcerpt).not.toContain("after-the-excerpt");
      expect(result.value.issues[0]?.mentionedFilesCount).toBe(1);
    }
    const body = requestBody(ctx.calls[0]);
    expect(body.variables).toEqual({ owner: "octocat", name: "Hello-World", first: 50 });
  });

  it("returns NotFound when the repository is null and validates pageSize", async () => {
    const issuePage = fixture("issues-page.json") as {
      readonly data: { readonly rateLimit: unknown };
    };
    const missing = setup(() =>
      jsonResponse(200, {
        data: { repository: null, rateLimit: issuePage.data.rateLimit },
      }),
    );
    const notFound = await missing.api.issuesPage("ghost", "missing");
    expect(notFound.ok).toBe(false);
    if (!notFound.ok) {
      expect(notFound.error.kind).toBe("not_found");
    }

    const invalid = setup(() => jsonResponse(200, fixture("issues-page.json")));
    const badOptions = await invalid.api.issuesPage("octocat", "Hello-World", null, {
      pageSize: 0,
    });
    expect(badOptions.ok).toBe(false);
    if (!badOptions.ok) {
      expect(badOptions.error.kind).toBe("forbidden");
      expect(badOptions.error.status).toBe(422);
    }
    expect(invalid.calls).toHaveLength(0);
  });
});

describe("userMergedPullRequests", () => {
  const cutoffDecember = new Date("2026-12-01T00:00:00Z");

  it("queries per user, maps closing issues, and stops after a full page older than mergedSince", async () => {
    const ctx = setup((_call, index) =>
      jsonResponse(
        200,
        fixture(index === 0 ? "user-merged-prs-page-1.json" : "user-merged-prs-page-2.json"),
      ),
    );
    const result = await ctx.api.userMergedPullRequests("alice", {
      mergedSince: cutoffDecember,
      pageSize: 2,
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.pagesFetched).toBe(2);
      expect(result.value.truncated).toBe(false);
      expect(result.value.nextCursor).toBeNull();
      expect(result.value.pullRequests).toHaveLength(1);
      const pr = result.value.pullRequests[0];
      expect(pr?.nodeId).toBe("PR_kwDOExample1");
      expect(pr?.number).toBe(42);
      expect(pr?.title).toBe("Add JSON output flag");
      expect(pr?.url).toBe("https://github.com/octocat/Hello-World/pull/42");
      expect(pr?.authorLogin).toBe("alice");
      expect(pr?.mergedByLogin).toBe("octocat");
      expect(pr?.additions).toBe(120);
      expect(pr?.deletions).toBe(8);
      expect(pr?.changedFiles).toBe(3);
      expect(pr?.mergedAt.toISOString()).toBe("2026-12-10T10:00:00.000Z");
      expect(pr?.updatedAt.toISOString()).toBe("2026-12-12T10:00:00.000Z");
      expect(pr?.repository.githubId).toBe(1296269n);
      expect(pr?.repository.nodeId).toBe("R_kgDOExample");
      expect(pr?.repository.databaseId).toBe(1296269);
      expect(pr?.repository.fullName).toBe("octocat/Hello-World");
      expect(pr?.repository.ownerLogin).toBe("octocat");
      expect(pr?.repository.name).toBe("Hello-World");
      expect(pr?.closingIssues).toEqual([
        { number: 101, repoFullName: "octocat/Hello-World" },
        { number: 7, repoFullName: null },
      ]);
      expect(pr?.testsTouched).toBe("yes");
      expect(pr?.filesTruncated).toBe(false);
    }

    expect(ctx.calls).toHaveLength(2);
    const firstBody = requestBody(ctx.calls[0]);
    expect(firstBody.variables).toEqual({ login: "alice", first: 2 });
    expect(firstBody.query).toContain("user(login: $login)");
    expect(firstBody.query).toContain(
      "pullRequests(first: $first, after: $after, states: [MERGED], orderBy: { field: UPDATED_AT, direction: DESC })",
    );
    expect(firstBody.query).toContain("closingIssuesReferences(first: 5)");
    expect(firstBody.query).toContain("files(first: 100)");
    const secondBody = requestBody(ctx.calls[1]);
    expect(secondBody.variables).toEqual({
      login: "alice",
      first: 2,
      after: "cursor-page-2",
    });
  });

  it("returns truncated with nextCursor when maxPages is hit", async () => {
    const ctx = setup(() => jsonResponse(200, fixture("user-merged-prs-page-1.json")));
    const result = await ctx.api.userMergedPullRequests("alice", {
      mergedSince: cutoffDecember,
      pageSize: 2,
      maxPages: 1,
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.pagesFetched).toBe(1);
      expect(result.value.truncated).toBe(true);
      expect(result.value.nextCursor).toBe("cursor-page-2");
      expect(result.value.pullRequests).toHaveLength(1);
    }
    expect(ctx.calls).toHaveLength(1);
  });

  it("keeps out-of-order merged PRs when mergedSince is earlier and reports yes/no test coverage", async () => {
    const ctx = setup(() => jsonResponse(200, fixture("user-merged-prs-page-1.json")));
    const result = await ctx.api.userMergedPullRequests("alice", {
      mergedSince: new Date("2026-11-01T00:00:00Z"),
      pageSize: 2,
      maxPages: 1,
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.pullRequests).toHaveLength(2);
      expect(result.value.pullRequests[0]?.testsTouched).toBe("yes");
      const second = result.value.pullRequests[1];
      expect(second?.testsTouched).toBe("no");
      expect(second?.filesTruncated).toBe(false);
      expect(second?.authorLogin).toBeNull();
      expect(second?.mergedByLogin).toBeNull();
      expect(second?.repository.databaseId).toBeNull();
      expect(second?.repository.githubId).toBe(777777n);
      expect(second?.closingIssues).toEqual([]);
      expect(result.value.truncated).toBe(true);
      expect(result.value.nextCursor).toBe("cursor-page-2");
    }
  });

  it("reports testsTouched as unknown when the file list is truncated", async () => {
    const ctx = setup(() => jsonResponse(200, fixture("user-merged-prs-unknown.json")));
    const result = await ctx.api.userMergedPullRequests("alice", {
      mergedSince: new Date("2026-11-01T00:00:00Z"),
      pageSize: 1,
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.pagesFetched).toBe(1);
      expect(result.value.truncated).toBe(false);
      expect(result.value.nextCursor).toBeNull();
      expect(result.value.pullRequests).toHaveLength(1);
      const pr = result.value.pullRequests[0];
      expect(pr?.testsTouched).toBe("unknown");
      expect(pr?.filesTruncated).toBe(true);
      expect(pr?.closingIssues).toEqual([{ number: 103, repoFullName: "octocat/Hello-World" }]);
    }
  });

  it("maps a missing user to NotFound and rejects an invalid mergedSince", async () => {
    const ctx = setup(() =>
      jsonResponse(200, fixture("user-not-found.json"), {
        "x-github-request-id": "req-gql-user",
      }),
    );
    const result = await ctx.api.userMergedPullRequests("ghost", {
      mergedSince: cutoffDecember,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.kind).toBe("not_found");
      expect(result.error.retryable).toBe(false);
      expect(result.error.status).toBe(404);
      expect(result.error.requestId).toBe("req-gql-user");
    }

    const nullUserResponse = fixture("user-not-found.json") as {
      errors?: unknown;
    };
    delete nullUserResponse.errors;
    const nullUser = setup(() => jsonResponse(200, nullUserResponse));
    const nullUserResult = await nullUser.api.userMergedPullRequests("ghost", {
      mergedSince: cutoffDecember,
    });
    expect(nullUserResult.ok).toBe(false);
    if (!nullUserResult.ok) {
      expect(nullUserResult.error.kind).toBe("not_found");
    }

    const invalid = setup(() => jsonResponse(200, fixture("user-not-found.json")));
    const badDate = await invalid.api.userMergedPullRequests("alice", {
      mergedSince: new Date("not a date"),
    });
    expect(badDate.ok).toBe(false);
    if (!badDate.ok) {
      expect(badDate.error.kind).toBe("forbidden");
      expect(badDate.error.status).toBe(422);
    }
    expect(invalid.calls).toHaveLength(0);
  });
});

describe("batchRepoStats", () => {
  const batchFixture = fixture("batch-repo-stats.json") as {
    readonly data: { readonly r0: unknown };
  };
  const repoBase = batchFixture.data.r0;

  function batchHandler(
    onAliasCount?: (count: number, index: number) => number,
  ): (call: RecordedCall, index: number) => Response {
    return (call, index) => {
      const body = requestBody(call);
      const aliasCount = Object.keys(body.variables).filter((key) => key.startsWith("id")).length;
      const cost = onAliasCount?.(aliasCount, index) ?? aliasCount;
      const data: Record<string, unknown> = {
        rateLimit: {
          limit: 5000,
          remaining: 4800 - index,
          used: 200 + index,
          resetAt: "2026-12-17T01:00:00Z",
          cost,
        },
      };
      for (let aliasIndex = 0; aliasIndex < aliasCount; aliasIndex += 1) {
        data[`r${aliasIndex}`] = JSON.parse(JSON.stringify(repoBase)) as unknown;
      }
      return jsonResponse(200, { data });
    };
  }

  it("caps each request at 50 aliases and normalizes every item", async () => {
    const ctx = setup(batchHandler());
    const ids = Array.from({ length: 51 }, (_, index) => `R_kgDO${index}`);
    const result = await ctx.api.batchRepoStats(ids);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value).toHaveLength(51);
      expect(result.value[0]?.nodeId).toBe("R_kgDO0");
      expect(result.value[0]?.repo?.githubId).toBe(1296269n);
      expect(result.value[0]?.repo?.topics).toEqual(["cli"]);
      expect(result.value[0]?.error).toBeNull();
      expect(result.value[50]?.nodeId).toBe("R_kgDO50");
      expect(result.value[50]?.repo?.fullName).toBe("octocat/Hello-World");
    }

    expect(ctx.calls).toHaveLength(2);
    const firstQuery = requestBody(ctx.calls[0]).query;
    expect(firstQuery).toContain("$id0: ID!");
    expect(firstQuery).toContain("$id49: ID!");
    expect(firstQuery).not.toContain("$id50");
    expect(firstQuery).toContain("r0: node(id: $id0)");
    expect(firstQuery).toContain("r49: node(id: $id49)");
    expect(firstQuery).toContain("... on Repository");
    const secondQuery = requestBody(ctx.calls[1]).query;
    expect(secondQuery).toContain("$id0: ID!");
    expect(secondQuery).not.toContain("$id1:");
  });

  it("calibrates the next chunk size from the actual rateLimit.cost", async () => {
    const ctx = setup(
      batchHandler((aliasCount) => {
        if (aliasCount === 12) {
          return 48;
        }
        if (aliasCount === 3) {
          return 6;
        }
        return aliasCount;
      }),
    );
    const ids = Array.from({ length: 20 }, (_, index) => `R_kgDO${index}`);
    const result = await ctx.api.batchRepoStats(ids, { maxEstimatedCost: 12 });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value).toHaveLength(20);
    }
    const aliasCounts = ctx.calls.map((call) => {
      const body = requestBody(call);
      return Object.keys(body.variables).filter((key) => key.startsWith("id")).length;
    });
    // 12 aliases at 1 pt each; cost 48 makes the next estimate 4 pt/alias -> 3;
    // cost 6 makes it 2 pt/alias -> 6 but only 5 ids remain.
    expect(aliasCounts).toEqual([12, 3, 5]);
  });

  it("maps per-alias GraphQL errors and null aliases to item errors", async () => {
    const ctx = setup(() => jsonResponse(200, fixture("batch-repo-stats.json")));
    const result = await ctx.api.batchRepoStats([
      "R_kgDOExample",
      "R_kgDOMissing",
      "R_kgDOForbidden",
    ]);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value).toHaveLength(3);
      expect(result.value[0]?.nodeId).toBe("R_kgDOExample");
      expect(result.value[0]?.repo?.githubId).toBe(1296269n);
      expect(result.value[0]?.error).toBeNull();
      expect(result.value[1]?.nodeId).toBe("R_kgDOMissing");
      expect(result.value[1]?.repo).toBeNull();
      expect(result.value[1]?.error?.kind).toBe("not_found");
      expect(result.value[2]?.nodeId).toBe("R_kgDOForbidden");
      expect(result.value[2]?.repo).toBeNull();
      expect(result.value[2]?.error?.kind).toBe("forbidden");
      expect(result.value[2]?.error?.status).toBe(403);
    }
  });

  it("rejects empty node ids without sending a request", async () => {
    const ctx = setup(() => jsonResponse(200, fixture("batch-repo-stats.json")));
    const result = await ctx.api.batchRepoStats([""]);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.kind).toBe("forbidden");
      expect(result.error.status).toBe(422);
    }
    expect(ctx.calls).toHaveLength(0);
  });
});
