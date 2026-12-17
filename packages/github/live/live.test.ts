import { loadGitHubTokens } from "@osquest/config";
import { describe, expect, it } from "vitest";
import { createGitHubClient } from "../src/index";

const tokens = loadGitHubTokens();
const liveSuite = tokens.length > 0 ? describe : describe.skip;

liveSuite("live GitHub API (opt-in)", () => {
  it("runs real REST and GraphQL calls against a small public repo", async () => {
    const client = createGitHubClient({ tokens });

    const repo = await client.rest.getRepo("octocat", "Hello-World");
    expect(repo.ok, repo.ok ? "" : repo.error.kind).toBe(true);
    if (repo.ok && !repo.value.notModified) {
      expect(repo.value.repo.githubId).toBeGreaterThan(0n);
      expect(repo.value.repo.fullName.length).toBeGreaterThan(0);
    }

    const readme = await client.rest.getReadme("octocat", "Hello-World", { maxChars: 200 });
    expect(readme.ok, readme.ok ? "" : readme.error.kind).toBe(true);
    if (readme.ok && !readme.value.notModified) {
      expect(readme.value.file.path.length).toBeGreaterThan(0);
    }

    const overview = await client.graphql.repoOverview("octocat", "Hello-World");
    expect(overview.ok, overview.ok ? "" : overview.error.kind).toBe(true);
    if (overview.ok) {
      expect(overview.value.repo.githubId).toBeGreaterThan(0n);
      expect(overview.value.repo.fullName.length).toBeGreaterThan(0);
    }
  }, 30_000);
});
