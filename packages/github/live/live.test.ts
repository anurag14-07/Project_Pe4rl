import { loadGitHubTokens } from "@osquest/config";
import { describe, expect, it } from "vitest";
import { createGitHubClient } from "../src/index";

const tokens = loadGitHubTokens();
const hasTokens = tokens.length > 0;

if (!hasTokens) {
  process.stdout.write("live: skipped (no GITHUB_TOKENS)\n");
}

describe("live GitHub API (opt-in)", () => {
  it.skipIf(!hasTokens)(
    "runs real REST and GraphQL calls against a small public repo",
    async () => {
      const client = createGitHubClient({ tokens });
      let callsOk = 0;
      try {
        const repo = await client.rest.getRepo("octocat", "Hello-World");
        if (repo.ok) {
          callsOk += 1;
        }
        expect(repo.ok, repo.ok ? "" : repo.error.kind).toBe(true);
        if (repo.ok && !repo.value.notModified) {
          expect(repo.value.repo.githubId).toBeGreaterThan(0n);
          expect(repo.value.repo.fullName.length).toBeGreaterThan(0);
        }

        const readme = await client.rest.getReadme("octocat", "Hello-World", { maxChars: 200 });
        if (readme.ok) {
          callsOk += 1;
        }
        expect(readme.ok, readme.ok ? "" : readme.error.kind).toBe(true);
        if (readme.ok && !readme.value.notModified) {
          expect(readme.value.file.path.length).toBeGreaterThan(0);
        }

        const overview = await client.graphql.repoOverview("octocat", "Hello-World");
        if (overview.ok) {
          callsOk += 1;
        }
        expect(overview.ok, overview.ok ? "" : overview.error.kind).toBe(true);
        if (overview.ok) {
          expect(overview.value.repo.githubId).toBeGreaterThan(0n);
          expect(overview.value.repo.fullName.length).toBeGreaterThan(0);
        }
      } finally {
        const coreRemaining = client.pool.snapshot(0, "core")?.remaining ?? 0;
        const graphqlCost = client.pool.lastCost(0, "graphql") ?? 0;
        process.stdout.write(
          `live: ${callsOk} calls ok, core quota remaining ${coreRemaining}, graphql cost ${graphqlCost}\n`,
        );
      }
    },
    30_000,
  );
});
