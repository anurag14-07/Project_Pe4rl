import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { InMemoryETagStore } from "./etag-store";
import { type FetchLike, GitHubHttp } from "./http";
import { classifyTestsTouched, isTestPath, normalizeRestIssue, truncateBody } from "./normalizers";
import { isRevertPullRequest, parseNextLink, RestApi } from "./rest";

function fixture(name: string): unknown {
  const raw = readFileSync(new URL(`./fixtures/rest/${name}`, import.meta.url), "utf8");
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
  readonly headers: Headers;
}

function setup(
  handler: (call: RecordedCall, index: number) => Promise<Response> | Response,
  options: {
    readonly tokens?: readonly string[];
    readonly etagStore?: InMemoryETagStore;
    readonly waitForSearchSlot?: boolean;
  } = {},
) {
  const calls: RecordedCall[] = [];
  const sleepCalls: number[] = [];
  let current = new Date("2026-12-17T00:00:00Z").getTime();
  const now = () => new Date(current);
  const fetch: FetchLike = async (input, init) => {
    const call: RecordedCall = { url: input, headers: new Headers(init?.headers) };
    calls.push(call);
    return handler(call, calls.length - 1);
  };
  const http = new GitHubHttp({
    tokens: options.tokens ?? ["fake-token-a", "fake-token-b"],
    fetch,
    now,
    sleep: async (ms) => {
      sleepCalls.push(ms);
      current += ms;
    },
    random: () => 0.5,
    ...(options.etagStore !== undefined ? { etagStore: options.etagStore } : {}),
    ...(options.waitForSearchSlot !== undefined
      ? { waitForSearchSlot: options.waitForSearchSlot }
      : {}),
  });
  return { api: new RestApi(http), calls, sleepCalls, http };
}

describe("getRepo", () => {
  it("normalizes an active repository with a bigint id", async () => {
    const ctx = setup(() => jsonResponse(200, fixture("repo-active.json")));
    const result = await ctx.api.getRepo("octocat", "Hello-World");
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.notModified).toBe(false);
      if (!result.value.notModified) {
        expect(result.value.repo.githubId).toBe(1296269n);
        expect(result.value.repo.fullName).toBe("octocat/Hello-World");
        expect(result.value.repo.owner).toBe("octocat");
        expect(result.value.repo.primaryLanguage).toBe("TypeScript");
        expect(result.value.repo.topics).toEqual(["cli", "open-source"]);
        expect(result.value.repo.licenseSpdx).toBe("MIT");
        expect(result.value.repo.stars).toBe(1520);
        expect(result.value.repo.isArchived).toBe(false);
        expect(result.value.repo.isEmpty).toBe(false);
        expect(result.value.renamedFrom).toBeNull();
      }
    }
    expect(ctx.calls[0]?.url).toBe("https://api.github.com/repos/octocat/Hello-World");
  });

  it("normalizes an archived repository", async () => {
    const ctx = setup(() => jsonResponse(200, fixture("repo-archived.json")));
    const result = await ctx.api.getRepo("acme", "legacy-tool");
    expect(result.ok).toBe(true);
    if (result.ok && !result.value.notModified) {
      expect(result.value.repo.isArchived).toBe(true);
      expect(result.value.repo.licenseSpdx).toBeNull();
    }
  });

  it("normalizes an empty repository", async () => {
    const ctx = setup(() => jsonResponse(200, fixture("repo-empty.json")));
    const result = await ctx.api.getRepo("fresh", "empty-project");
    expect(result.ok).toBe(true);
    if (result.ok && !result.value.notModified) {
      expect(result.value.repo.isEmpty).toBe(true);
      expect(result.value.repo.primaryLanguage).toBeNull();
      expect(result.value.repo.pushedAt).toBeNull();
      expect(result.value.repo.description).toBeNull();
      expect(result.value.repo.topics).toEqual([]);
    }
  });

  it("maps a deleted repository (404) to NotFound", async () => {
    const ctx = setup(() =>
      jsonResponse(404, fixture("error-404.json"), { "x-github-request-id": "req-404" }),
    );
    const result = await ctx.api.getRepo("ghost", "deleted-repo");
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.kind).toBe("not_found");
      expect(result.error.retryable).toBe(false);
      expect(result.error.status).toBe(404);
      expect(result.error.requestId).toBe("req-404");
    }
  });

  it("follows a 301 rename and reports renamedFrom", async () => {
    const ctx = setup((_call, index) => {
      if (index === 0) {
        return jsonResponse(
          301,
          { message: "Moved Permanently" },
          { location: "https://api.github.com/repos/octocat/Hello-World-Renamed" },
        );
      }
      return jsonResponse(200, fixture("repo-renamed.json"));
    });
    const result = await ctx.api.getRepo("octocat", "Hello-World");
    expect(result.ok).toBe(true);
    if (result.ok && !result.value.notModified) {
      expect(result.value.repo.fullName).toBe("octocat/Hello-World-Renamed");
      expect(result.value.renamedFrom).toBe("octocat/Hello-World");
    }
    expect(ctx.calls.map((call) => call.url)).toEqual([
      "https://api.github.com/repos/octocat/Hello-World",
      "https://api.github.com/repos/octocat/Hello-World-Renamed",
    ]);
    expect(ctx.calls[1]?.headers.get("authorization")).toBe("Bearer fake-token-a");
  });

  it("sends If-None-Match on a repeated getRepo call and returns notModified on 304", async () => {
    const store = new InMemoryETagStore();
    const ctx = setup(
      (_call, index) => {
        if (index === 0) {
          return jsonResponse(200, fixture("repo-active.json"), { etag: '"repo-v1"' });
        }
        return jsonResponse(304, null, { etag: '"repo-v1"' });
      },
      { etagStore: store },
    );
    const first = await ctx.api.getRepo("octocat", "Hello-World");
    expect(first.ok).toBe(true);
    if (first.ok) {
      expect(first.value.notModified).toBe(false);
    }
    expect(ctx.calls[0]?.headers.get("if-none-match")).toBeNull();

    const second = await ctx.api.getRepo("octocat", "Hello-World");
    expect(second).toEqual({ ok: true, value: { notModified: true } });
    expect(ctx.calls[1]?.headers.get("if-none-match")).toBe('"repo-v1"');
    const validator = await store.get("GET https://api.github.com/repos/octocat/Hello-World");
    expect(validator?.etag).toBe('"repo-v1"');
  });

  it("rejects unsafe REST numeric ids as SchemaMismatch", async () => {
    const raw = fixture("repo-active.json") as Record<string, unknown>;
    const ctx = setup(() => jsonResponse(200, { ...raw, id: 9007199254740992 }));
    const result = await ctx.api.getRepo("octocat", "Hello-World");
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.kind).toBe("schema_mismatch");
      expect(result.error.retryable).toBe(false);
      if (result.error.kind === "schema_mismatch") {
        expect(result.error.issues.join(" ")).toContain("id");
      }
    }
  });
});

describe("listContributors", () => {
  it("requests the top N contributors", async () => {
    const ctx = setup(() => jsonResponse(200, fixture("contributors.json")));
    const result = await ctx.api.listContributors("octocat", "Hello-World", { limit: 2 });
    expect(result.ok).toBe(true);
    if (result.ok && !result.value.notModified) {
      expect(result.value.contributors).toHaveLength(2);
      expect(result.value.contributors[0]?.login).toBe("octocat");
      expect(result.value.contributors[0]?.githubId).toBe(583231n);
      expect(result.value.contributors[1]?.avatarUrl).toContain("avatars");
    }
    const url = new URL(ctx.calls[0]?.url ?? "");
    expect(url.pathname).toBe("/repos/octocat/Hello-World/contributors");
    expect(url.searchParams.get("per_page")).toBe("2");
  });

  it("returns an empty list on 204 for an empty repository", async () => {
    const ctx = setup(() => jsonResponse(204, null));
    const result = await ctx.api.listContributors("fresh", "empty-project");
    expect(result).toEqual({ ok: true, value: { notModified: false, contributors: [] } });
  });

  it("uses conditional requests and returns notModified on 304", async () => {
    const store = new InMemoryETagStore();
    const ctx = setup(
      (_call, index) =>
        index === 0
          ? jsonResponse(200, fixture("contributors.json"), { etag: '"contrib-v1"' })
          : jsonResponse(304, null),
      { etagStore: store },
    );
    await ctx.api.listContributors("octocat", "Hello-World", { limit: 3 });
    const second = await ctx.api.listContributors("octocat", "Hello-World", { limit: 3 });
    expect(second).toEqual({ ok: true, value: { notModified: true } });
    expect(ctx.calls[1]?.headers.get("if-none-match")).toBe('"contrib-v1"');
  });
});

describe("getFileContent and getReadme", () => {
  it("decodes base64 file contents and applies maxChars", async () => {
    const ctx = setup(() => jsonResponse(200, fixture("file-codeowners.json")));
    const result = await ctx.api.getFileContent("octocat", "Hello-World", ".github/CODEOWNERS", {
      maxChars: 5,
    });
    expect(result.ok).toBe(true);
    if (result.ok && !result.value.notModified && result.value.entry.kind === "file") {
      expect(result.value.entry.file.content).toBe("# COD");
      expect(result.value.entry.file.truncated).toBe(true);
      expect(result.value.entry.file.path).toBe(".github/CODEOWNERS");
    }
    expect(new URL(ctx.calls[0]?.url ?? "").pathname).toBe(
      "/repos/octocat/Hello-World/contents/.github/CODEOWNERS",
    );
  });

  it("returns directory entries for a directory response", async () => {
    const ctx = setup(() => jsonResponse(200, fixture("file-directory.json")));
    const result = await ctx.api.getFileContent("octocat", "Hello-World", "docs");
    expect(result.ok).toBe(true);
    if (result.ok && !result.value.notModified && result.value.entry.kind === "directory") {
      expect(result.value.entry.entries).toHaveLength(2);
      expect(result.value.entry.entries[1]?.type).toBe("dir");
    }
  });

  it("marks encoding-none large files as having no content", async () => {
    const ctx = setup(() => jsonResponse(200, fixture("file-large.json")));
    const result = await ctx.api.getFileContent("octocat", "Hello-World", "assets/bundle.zip");
    expect(result.ok).toBe(true);
    if (result.ok && !result.value.notModified && result.value.entry.kind === "file") {
      expect(result.value.entry.file.content).toBeNull();
      expect(result.value.entry.file.truncated).toBe(true);
      expect(result.value.entry.file.encoding).toBe("none");
    }
  });

  it("maps a missing file to NotFound", async () => {
    const ctx = setup(() => jsonResponse(404, fixture("error-404.json")));
    const result = await ctx.api.getFileContent("octocat", "Hello-World", "missing.md");
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.kind).toBe("not_found");
    }
  });

  it("decodes the README and truncates excerpts", async () => {
    const ctx = setup(() => jsonResponse(200, fixture("readme.json")));
    const result = await ctx.api.getReadme("octocat", "Hello-World", { maxChars: 20 });
    expect(result.ok).toBe(true);
    if (result.ok && !result.value.notModified) {
      expect(result.value.file.content).toBe("# Hello World\n\nA sam");
      expect(result.value.file.truncated).toBe(true);
    }
    expect(new URL(ctx.calls[0]?.url ?? "").pathname).toBe("/repos/octocat/Hello-World/readme");
  });
});

describe("listOpenIssues", () => {
  it("follows Link pagination across 3 pages, excludes pull requests and passes since", async () => {
    const page2 =
      "https://api.github.com/repositories/1296269/issues?state=open&per_page=100&since=2026-12-01T00%3A00%3A00.000Z&page=2";
    const page3 =
      "https://api.github.com/repositories/1296269/issues?state=open&per_page=100&since=2026-12-01T00%3A00%3A00.000Z&page=3";
    const ctx = setup((_call, index) => {
      if (index === 0) {
        return jsonResponse(200, fixture("issues-page-1.json"), {
          link: `<${page2}>; rel="next", <${page3}>; rel="last"`,
        });
      }
      if (index === 1) {
        return jsonResponse(200, fixture("issues-page-2.json"), {
          link: `<${page3}>; rel="next"`,
        });
      }
      return jsonResponse(200, fixture("issues-page-3.json"));
    });

    const since = new Date("2026-12-01T00:00:00.000Z");
    const result = await ctx.api.listOpenIssues("octocat", "Hello-World", {
      since,
      perPage: 100,
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.map((issue) => issue.number)).toEqual([101, 103, 104, 105, 106]);
      expect(result.value[0]?.labels).toEqual(["good first issue", "enhancement"]);
      expect(result.value[1]?.authorLogin).toBeNull();
      expect(result.value[1]?.bodyExcerpt).toBeNull();
      expect(result.value[1]?.mentionedFilesCount).toBe(0);
      expect(result.value[0]?.githubId).toBe(9001n);
    }
    expect(ctx.calls).toHaveLength(3);
    const firstUrl = new URL(ctx.calls[0]?.url ?? "");
    expect(firstUrl.pathname).toBe("/repos/octocat/Hello-World/issues");
    expect(firstUrl.searchParams.get("state")).toBe("open");
    expect(firstUrl.searchParams.get("per_page")).toBe("100");
    expect(firstUrl.searchParams.get("since")).toBe("2026-12-01T00:00:00.000Z");
    expect(ctx.calls[1]?.url).toBe(page2);
    expect(ctx.calls[2]?.url).toBe(page3);
  });

  it("parses Link next links and validates perPage/since input", async () => {
    expect(parseNextLink('<https://api.github.com/x?page=2>; rel="next"')).toBe(
      "https://api.github.com/x?page=2",
    );
    expect(parseNextLink(null)).toBeNull();
    const ctx = setup(() => jsonResponse(200, []));
    const bad = await ctx.api.listOpenIssues("a", "b", { perPage: 101 });
    expect(bad.ok).toBe(false);
    if (!bad.ok) {
      expect(bad.error.kind).toBe("forbidden");
      expect(bad.error.status).toBe(422);
    }
    const invalidDate = await ctx.api.listOpenIssues("a", "b", { since: new Date("not a date") });
    expect(invalidDate.ok).toBe(false);
    expect(ctx.calls).toHaveLength(0);
  });

  it("truncates long issue bodies to the excerpt limit after counting mentioned files", () => {
    expect(truncateBody(null)).toBeNull();
    const long = "x".repeat(2_100);
    expect(truncateBody(long)?.length).toBe(2_000);
    const issue = normalizeRestIssue({
      id: 1n,
      node_id: "I_1",
      number: 1,
      title: "Title",
      body: `${long}\nSee src/after-the-excerpt.ts`,
      state: "open",
      labels: [],
      comments: 0,
      user: null,
      created_at: new Date(0),
      updated_at: new Date(0),
    });
    expect(issue.bodyExcerpt?.length).toBe(2_000);
    expect(issue.bodyExcerpt).not.toContain("after-the-excerpt");
    expect(issue.mentionedFilesCount).toBe(1);
  });
});

describe("searchRepositories", () => {
  it("queries search with validated options and normalizes items", async () => {
    const ctx = setup(() => jsonResponse(200, fixture("search-repositories.json")));
    const result = await ctx.api.searchRepositories("language:TypeScript stars:>100", {
      sort: "stars",
      order: "desc",
      perPage: 5,
      page: 2,
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.totalCount).toBe(2);
      expect(result.value.incompleteResults).toBe(false);
      expect(result.value.items).toHaveLength(2);
      expect(result.value.items[0]?.githubId).toBe(1296269n);
      expect(result.value.items[1]?.primaryLanguage).toBeNull();
    }
    const url = new URL(ctx.calls[0]?.url ?? "");
    expect(url.pathname).toBe("/search/repositories");
    expect(url.searchParams.get("q")).toBe("language:TypeScript stars:>100");
    expect(url.searchParams.get("sort")).toBe("stars");
    expect(url.searchParams.get("order")).toBe("desc");
    expect(url.searchParams.get("per_page")).toBe("5");
    expect(url.searchParams.get("page")).toBe("2");
  });

  it("rejects invalid search queries without sending a request", async () => {
    const ctx = setup(() => jsonResponse(200, fixture("search-repositories.json")));
    const empty = await ctx.api.searchRepositories("   ");
    expect(empty.ok).toBe(false);
    if (!empty.ok) {
      expect(empty.error.kind).toBe("forbidden");
      expect(empty.error.status).toBe(422);
    }
    const tooLong = await ctx.api.searchRepositories("a".repeat(257));
    expect(tooLong.ok).toBe(false);
    const tooManyOperators = await ctx.api.searchRepositories("a AND b OR c AND d OR e AND f OR g");
    expect(tooManyOperators.ok).toBe(false);
    expect(ctx.calls).toHaveLength(0);
  });
});

describe("test path classifier", () => {
  it("recognizes common test paths and reports tri-state results", () => {
    expect(isTestPath("src/foo.test.ts")).toBe(true);
    expect(isTestPath("tests/unit/foo.py")).toBe(true);
    expect(isTestPath("pkg/__tests__/App.tsx")).toBe(true);
    expect(isTestPath("src/index.ts")).toBe(false);
    expect(classifyTestsTouched(["src/index.ts", "src/foo.test.ts"], false)).toBe("yes");
    expect(classifyTestsTouched(["src/index.ts"], false)).toBe("no");
    expect(classifyTestsTouched(["src/index.ts"], true)).toBe("unknown");
  });
});

describe("getPullRequestState", () => {
  it("returns merged PR state with a Date mergedAt", async () => {
    const ctx = setup(() => jsonResponse(200, fixture("pull-request-merged.json")));
    const result = await ctx.api.getPullRequestState("octocat", "Hello-World", 42);
    expect(result).toEqual({
      ok: true,
      value: {
        number: 42,
        nodeId: "PR_kwDOExample42",
        url: "https://github.com/octocat/Hello-World/pull/42",
        state: "closed",
        merged: true,
        mergedAt: new Date("2026-12-10T10:00:00Z"),
      },
    });
    expect(ctx.calls[0]?.url).toBe("https://api.github.com/repos/octocat/Hello-World/pulls/42");
  });

  it("returns unmerged state with null mergedAt", async () => {
    const ctx = setup(() => jsonResponse(200, fixture("pull-request-unmerged.json")));
    const result = await ctx.api.getPullRequestState("octocat", "Hello-World", 43);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value).toMatchObject({
        number: 43,
        nodeId: "PR_kwDOExample43",
        state: "closed",
        merged: false,
        mergedAt: null,
      });
    }
  });

  it("validates pull numbers before making a request", async () => {
    const ctx = setup(() => jsonResponse(200, fixture("pull-request-merged.json")));
    const zero = await ctx.api.getPullRequestState("octocat", "Hello-World", 0);
    expect(zero.ok).toBe(false);
    if (!zero.ok) {
      expect(zero.error.kind).toBe("forbidden");
      expect(zero.error.status).toBe(422);
    }
    expect(ctx.calls).toHaveLength(0);
  });
});

describe("getIssueState", () => {
  it("returns open and closed issue states", async () => {
    const open = setup(() => jsonResponse(200, fixture("issue-state-open.json")));
    const openResult = await open.api.getIssueState("octocat", "Hello-World", 101);
    expect(openResult).toEqual({
      ok: true,
      value: { number: 101, state: "open", stateReason: null },
    });
    expect(open.calls[0]?.url).toBe("https://api.github.com/repos/octocat/Hello-World/issues/101");

    const closed = setup(() => jsonResponse(200, fixture("issue-state-closed.json")));
    const closedResult = await closed.api.getIssueState("octocat", "Hello-World", 101);
    expect(closedResult).toEqual({
      ok: true,
      value: { number: 101, state: "closed", stateReason: "reopened" },
    });
  });

  it("rejects invalid issue numbers without a request", async () => {
    const ctx = setup(() => jsonResponse(200, fixture("issue-state-open.json")));
    const result = await ctx.api.getIssueState("octocat", "Hello-World", -1);
    expect(result.ok).toBe(false);
    expect(ctx.calls).toHaveLength(0);
  });
});

describe("isRevertPullRequest", () => {
  const base = {
    owner: "octocat",
    repo: "Hello-World",
    pullRequestNumber: 42,
    body: null,
  };

  it("recognizes generated revert titles and explicit Reverts references", () => {
    expect(isRevertPullRequest({ ...base, title: 'Revert "Add JSON output flag"' })).toBe(true);
    expect(
      isRevertPullRequest({
        ...base,
        title: "Feature",
        body: "Reverts octocat/Hello-World#42\n\nThis reverts the change.",
      }),
    ).toBe(true);
    expect(isRevertPullRequest({ ...base, title: "Feature", body: "reverts #42" })).toBe(true);
    expect(isRevertPullRequest({ ...base, title: 'revert   "x"', body: null })).toBe(true);
  });

  it("does not match unrelated titles, other repos, other numbers or null bodies", () => {
    expect(isRevertPullRequest({ ...base, title: "Fix JSON output", body: null })).toBe(false);
    expect(
      isRevertPullRequest({ ...base, title: "Unrelated", body: "Reverts other/repo#42" }),
    ).toBe(false);
    expect(
      isRevertPullRequest({ ...base, title: "Unrelated", body: "Reverts octocat/Hello-World#420" }),
    ).toBe(false);
    expect(isRevertPullRequest({ ...base, title: "Unrelated", body: "Reverts #420" })).toBe(false);
    expect(
      isRevertPullRequest({ ...base, title: "Unrelated", body: "See octocat/Hello-World#42" }),
    ).toBe(false);
  });
});

describe("detectRevertPullRequest", () => {
  it("detects a merged revert PR cross-referenced from the original PR timeline", async () => {
    const ctx = setup(() => jsonResponse(200, fixture("timeline-reverted.json")));
    const result = await ctx.api.detectRevertPullRequest("octocat", "Hello-World", 42);
    expect(result).toEqual({
      ok: true,
      value: {
        reverted: true,
        revertPrNumber: 77,
        revertPrUrl: "https://github.com/octocat/Hello-World/pull/77",
        truncated: false,
      },
    });
    const url = new URL(ctx.calls[0]?.url ?? "");
    expect(url.pathname).toBe("/repos/octocat/Hello-World/issues/42/timeline");
    expect(url.searchParams.get("per_page")).toBe("100");
  });

  it("ignores ordinary references and unmerged revert PRs", async () => {
    const ctx = setup(() => jsonResponse(200, fixture("timeline-clean.json")));
    const result = await ctx.api.detectRevertPullRequest("octocat", "Hello-World", 42);
    expect(result).toEqual({
      ok: true,
      value: { reverted: false, revertPrNumber: null, revertPrUrl: null, truncated: false },
    });
  });

  it("follows Link pagination and reports truncation at maxPages", async () => {
    const page2 =
      "https://api.github.com/repos/octocat/Hello-World/issues/42/timeline?per_page=100&page=2";
    const ctx = setup((_call, index) =>
      index === 0
        ? jsonResponse(200, fixture("timeline-clean.json"), {
            link: `<${page2}>; rel="next"`,
          })
        : jsonResponse(200, fixture("timeline-reverted.json")),
    );
    const result = await ctx.api.detectRevertPullRequest("octocat", "Hello-World", 42);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value).toMatchObject({ reverted: true, revertPrNumber: 77 });
    }
    expect(ctx.calls.map((call) => call.url)).toEqual([
      "https://api.github.com/repos/octocat/Hello-World/issues/42/timeline?per_page=100",
      page2,
    ]);

    const capped = setup(() =>
      jsonResponse(200, fixture("timeline-clean.json"), {
        link: `<${page2}>; rel="next"`,
      }),
    );
    const cappedResult = await capped.api.detectRevertPullRequest("octocat", "Hello-World", 42, {
      maxPages: 1,
    });
    expect(cappedResult).toEqual({
      ok: true,
      value: { reverted: false, revertPrNumber: null, revertPrUrl: null, truncated: true },
    });
    expect(capped.calls).toHaveLength(1);
  });

  it("rejects non-GitHub next links and invalid options", async () => {
    const badLink = setup(() =>
      jsonResponse(200, [], { link: '<https://evil.example/timeline?page=2>; rel="next"' }),
    );
    const bad = await badLink.api.detectRevertPullRequest("octocat", "Hello-World", 42);
    expect(bad.ok).toBe(false);
    if (!bad.ok) {
      expect(bad.error.kind).toBe("forbidden");
      expect(bad.error.status).toBe(422);
    }

    const ctx = setup(() => jsonResponse(200, fixture("timeline-clean.json")));
    const invalid = await ctx.api.detectRevertPullRequest("octocat", "Hello-World", 42, {
      maxPages: 0,
    });
    expect(invalid.ok).toBe(false);
    expect(ctx.calls).toHaveLength(0);
  });

  it("skips revert-shaped PRs cross-referenced from a different repository", async () => {
    const body = [
      {
        event: "cross-referenced",
        source: {
          type: "issue",
          issue: {
            number: 88,
            title: 'Revert "Add JSON output flag"',
            body: "Reverts octocat/Hello-World#42",
            html_url: "https://github.com/other/repo/pull/88",
            repository: { full_name: "other/repo" },
            pull_request: {
              merged_at: "2026-12-12T10:00:00Z",
              html_url: "https://github.com/other/repo/pull/88",
            },
          },
        },
      },
    ];
    const ctx = setup(() => jsonResponse(200, body));
    const result = await ctx.api.detectRevertPullRequest("octocat", "Hello-World", 42);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.reverted).toBe(false);
    }
  });
});
