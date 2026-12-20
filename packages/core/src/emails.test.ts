import { describe, expect, it } from "vitest";
import {
  escapeHtml,
  renderDecorationUnlockedEmail,
  renderPointsAwardedEmail,
  renderSubmissionCuratorEmail,
  renderSubmissionDecisionEmail,
} from "./emails";

const SUBMISSION_ID = "11111111-1111-4111-8111-111111111111";

const FACTS = {
  githubId: "1234567890123456789",
  nodeId: "R_kgDOExample",
  fullName: "acme/widgets",
  description: "A curated example repository",
  primaryLanguage: "TypeScript",
  topics: ["cli"],
  licenseSpdx: "MIT",
  stars: 420,
  forks: 27,
  openIssuesCount: 12,
  pushedAt: "2026-11-01T00:00:00.000Z",
  githubCreatedAt: "2024-01-01T00:00:00.000Z",
  defaultBranch: "main",
  isArchived: false,
  isFork: false,
  readmePresent: true,
  readmeExcerpt: "# Widgets",
  fetchedAt: "2026-12-20T12:00:00.000Z",
};

describe("email templates", () => {
  it("escapes HTML metacharacters", () => {
    expect(escapeHtml(`<a href="x">Tom & Jerry's</a>`)).toBe(
      "&lt;a href=&quot;x&quot;&gt;Tom &amp; Jerry&#39;s&lt;/a&gt;",
    );
  });

  it("renders the curator pending email without approve/reject links", () => {
    const rendered = renderSubmissionCuratorEmail({
      submissionId: SUBMISSION_ID,
      repoUrl: "https://github.com/acme/widgets",
      facts: FACTS,
      pitch: "A great CLI for widgets <script>alert(1)</script> that deserves listing.",
      submitterLogin: "alice",
      submitterIsOwner: true,
      submitterDeclaredMaintainer: true,
      reviewUrl: `https://osquest.example/admin/submissions/${SUBMISSION_ID}`,
    });
    expect(rendered).toMatchSnapshot();
    expect(rendered.html).not.toContain("<script>");
    expect(rendered.html).not.toContain("/approve");
    expect(rendered.html).not.toContain("/reject");
    expect(rendered.text).toContain("alice");
    expect(rendered.text).toContain("repository owner");
  });

  it("renders unknown ownership and non-maintainer text", () => {
    const rendered = renderSubmissionCuratorEmail({
      submissionId: SUBMISSION_ID,
      repoUrl: "https://github.com/acme/widgets",
      facts: FACTS,
      pitch: "A great CLI for widgets that deserves listing on the site.",
      submitterLogin: "bob",
      submitterIsOwner: null,
      submitterDeclaredMaintainer: false,
      reviewUrl: `https://osquest.example/admin/submissions/${SUBMISSION_ID}`,
    });
    expect(rendered.text).toContain("ownership is unknown");
    expect(rendered.text).toContain("Declared maintainer: no");
  });

  it.each([
    ["approved", "approved", "Submission approved"],
    ["rejected", "not accepted", "Submission not accepted"],
    ["auto_rejected", "automatically declined", "Submission automatically declined"],
  ] as const)("renders the %s submitter email", (event, textNeedle, htmlNeedle) => {
    const rendered = renderSubmissionDecisionEmail({
      submissionId: SUBMISSION_ID,
      event,
      repoUrl: "https://github.com/acme/widgets",
      repoFullName: "acme/widgets",
      submitterLogin: "alice",
      reason: event === "approved" ? null : "No license file <missing>.",
      curatedSummary: event === "approved" ? "A curated widget CLI." : null,
      submissionsUrl: "https://osquest.example/my/submissions",
    });
    expect(rendered).toMatchSnapshot();
    expect(rendered.subject).toContain("acme/widgets");
    expect(rendered.html).toContain(htmlNeedle);
    expect(rendered.text).toContain(textNeedle);
  });

  it("validates input and rejects non-http(s) URLs", () => {
    expect(() =>
      renderSubmissionDecisionEmail({
        submissionId: SUBMISSION_ID,
        event: "approved",
        repoUrl: "javascript:alert(1)",
        repoFullName: "acme/widgets",
        submitterLogin: "alice",
        reason: null,
        curatedSummary: null,
        submissionsUrl: "https://osquest.example/my/submissions",
      }),
    ).toThrow();
    expect(() =>
      renderSubmissionDecisionEmail({
        submissionId: "not-a-uuid",
        event: "approved",
        repoUrl: "https://github.com/acme/widgets",
        repoFullName: "acme/widgets",
        submitterLogin: "alice",
        reason: null,
        curatedSummary: null,
        submissionsUrl: "https://osquest.example/my/submissions",
      }),
    ).toThrow();
  });

  it("renders the points awarded email with and without a PR number", () => {
    const withPr = renderPointsAwardedEmail({
      login: "alice",
      points: 144,
      repoFullName: "acme/widgets",
      prNumber: 12,
      pointsUrl: "https://osquest.example/points",
    });
    expect(withPr.subject).toBe("You earned 144 points on OSQuest");
    expect(withPr.html).toContain("Points awarded");
    expect(withPr.html).toContain("acme/widgets (PR #12)");
    expect(withPr.html).toContain("https://osquest.example/points");
    expect(withPr.text).toContain("PR #12");
    expect(withPr.text).toContain("View your points history:");
    expect(withPr.html).not.toContain("<script>");

    const withoutPr = renderPointsAwardedEmail({
      login: "bob",
      points: 25,
      repoFullName: "acme/<widgets>",
      prNumber: null,
      pointsUrl: "https://osquest.example/points",
    });
    expect(withoutPr.text).toContain("a merged pull request");
    expect(withoutPr.html).toContain("acme/&lt;widgets&gt;");
    expect(withoutPr.html).not.toContain("<widgets>");
  });

  it("renders the decoration unlocked email and escapes markup", () => {
    const rendered = renderDecorationUnlockedEmail({
      login: "alice",
      decorationName: "Kindled Frame",
      decorationDescription: "Reach a 1700 rating <hard>.",
      profileUrl: "https://osquest.example/u/alice",
    });
    expect(rendered.subject).toBe("Decoration unlocked: Kindled Frame");
    expect(rendered.html).toContain("Decoration unlocked");
    expect(rendered.html).toContain("&lt;hard&gt;");
    expect(rendered.html).not.toContain("<hard>");
    expect(rendered.html).toContain("https://osquest.example/u/alice");
    expect(rendered.text).toContain("Reach a 1700 rating <hard>.");
    expect(rendered.text).toContain("Open your profile:");
  });

  it.each([
    {
      name: "points non-positive",
      run: () =>
        renderPointsAwardedEmail({
          login: "alice",
          points: 0,
          repoFullName: "acme/widgets",
          prNumber: 1,
          pointsUrl: "https://osquest.example/points",
        }),
    },
    {
      name: "points URL non-http",
      run: () =>
        renderPointsAwardedEmail({
          login: "alice",
          points: 10,
          repoFullName: "acme/widgets",
          prNumber: null,
          pointsUrl: "javascript:alert(1)",
        }),
    },
    {
      name: "decoration empty name",
      run: () =>
        renderDecorationUnlockedEmail({
          login: "alice",
          decorationName: "",
          decorationDescription: "desc",
          profileUrl: "https://osquest.example/u/alice",
        }),
    },
    {
      name: "decoration non-http profile URL",
      run: () =>
        renderDecorationUnlockedEmail({
          login: "alice",
          decorationName: "Badge",
          decorationDescription: "desc",
          profileUrl: "ftp://osquest.example/u/alice",
        }),
    },
  ])("rejects invalid gamification email input: $name", ({ run }) => {
    expect(run).toThrow();
  });
});
