import type { MetadataRoute } from "next";
import { getAllListedRepos, getAllOpenIssues } from "@/lib/data";
import { canonicalUrl } from "@/lib/site";

export const dynamic = "force-dynamic";

export function generateSitemaps(): Array<{ id: string }> {
  return [{ id: "repos" }, { id: "issues" }];
}

export default async function sitemap({
  id,
}: {
  id: Promise<string>;
}): Promise<MetadataRoute.Sitemap> {
  const resolvedId = await id;
  if (resolvedId === "issues") {
    const issues = await getAllOpenIssues();
    return issues.map((issue) => {
      const [owner, name] = issue.repoFullName.split("/", 2) as [string, string];
      return {
        url: `${canonicalUrl(`/repos/${owner}/${name}`)}#issue-${issue.id}`,
        lastModified: issue.githubUpdatedAt,
        changeFrequency: "daily" as const,
        priority: 0.6,
      };
    });
  }

  const repos = await getAllListedRepos();
  return [
    { url: canonicalUrl("/"), changeFrequency: "daily" as const, priority: 1 },
    { url: canonicalUrl("/projects"), changeFrequency: "daily" as const, priority: 0.9 },
    { url: canonicalUrl("/issues"), changeFrequency: "daily" as const, priority: 0.8 },
    { url: canonicalUrl("/about"), changeFrequency: "monthly" as const, priority: 0.4 },
    { url: canonicalUrl("/how-points-work"), changeFrequency: "monthly" as const, priority: 0.4 },
    ...repos.map((repo) => ({
      url: canonicalUrl(`/repos/${repo.owner}/${repo.name}`),
      lastModified: repo.pushedAt ?? undefined,
      changeFrequency: "weekly" as const,
      priority: 0.8,
    })),
  ];
}
