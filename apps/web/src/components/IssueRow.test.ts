import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/link", () => ({
  default: (props: { href: string; children?: ReactNode; [key: string]: unknown }) => {
    const { href, children, ...rest } = props;
    return createElement("a", { href, ...rest }, children);
  },
}));

vi.mock("./WorkOnButton", () => ({
  WorkOnButton: ({ issueId }: { issueId: string }) =>
    createElement("a", { href: `/api/claims/start?issue=${issueId}` }, "Work on this"),
}));

import type { IssueData } from "../lib/data";
import { IssueRow } from "./IssueRow";

const baseIssue: IssueData = {
  id: "issue-1",
  githubId: "123",
  nodeId: "I_1",
  repoId: "repo-1",
  repoFullName: "octocat/hello-world",
  primaryLanguage: "TypeScript",
  repoStars: 1234,
  repoGithubCreatedAt: null,
  number: 42,
  title: "Fix the thing",
  bodyExcerpt: "Short excerpt",
  state: "open",
  labels: ["bug", "good first issue"],
  commentsCount: 12,
  authorLogin: "octocat",
  githubCreatedAt: "2026-12-01T00:00:00.000Z",
  githubUpdatedAt: "2026-12-02T00:00:00.000Z",
  difficulty: "medium",
  difficultySource: "heuristic",
  rating: 1300,
  ratingSource: "ai",
  ratingReasons: ["Has tests", "Touches core"],
  points: 130,
  lastSyncedAt: null,
};

describe("IssueRow", () => {
  it("renders a keyboard/tap-accessible rating disclosure linked to its reasons", () => {
    const html = renderToStaticMarkup(createElement(IssueRow, { issue: baseIssue }));

    expect(html).toContain('<details class="rating-disclosure">');
    expect(html).toContain(
      '<summary class="chip chip-medium rating-chip" aria-describedby="rating-reasons-issue-1">',
    );
    expect(html).toContain("1300 rating · 130 pts");
    expect(html).toContain('id="rating-reasons-issue-1" class="rating-reasons"');
    expect(html).toContain("Rating 1300 · 130 pts · source: ai");
    expect(html).toContain("Has tests");
    expect(html).toContain("Touches core");
    expect(html).not.toContain("medium ·");
  });

  it("explains when no rating reasons were recorded", () => {
    const html = renderToStaticMarkup(
      createElement(IssueRow, { issue: { ...baseIssue, ratingReasons: [] } }),
    );

    expect(html).toContain("No rating explanation was recorded.");
  });
});
