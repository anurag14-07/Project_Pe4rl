import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => undefined }),
}));
vi.mock("next/link", () => ({
  default: (props: { href: string; children?: ReactNode; [key: string]: unknown }) => {
    const { href, children, ...rest } = props;
    return createElement("a", { href, ...rest }, children);
  },
}));

import { AdminNav } from "./AdminNav";
import { AdminSubmissionReviewActions } from "./AdminSubmissionReviewActions";
import { BanUnbanButton, RoleManagementForm } from "./AdminSystemActions";
import { SubmissionForm } from "./SubmissionForm";

const SUBMISSION_ID = "22222222-2222-4222-8222-222222222222";

describe("SubmissionForm", () => {
  it("renders accessible fields, counters and validation hints", () => {
    const html = renderToStaticMarkup(createElement(SubmissionForm, { submitterLogin: "octocat" }));
    expect(html).toContain('aria-label="Submit your repository"');
    expect(html).toContain('id="submission-project-name"');
    expect(html).toContain('name="projectName"');
    expect(html).toContain('maxLength="80"');
    expect(html).toContain('id="submission-repo-url"');
    expect(html).toContain('placeholder="https://github.com/octocat/your-repo"');
    expect(html).toContain('id="submission-description"');
    expect(html).toContain('maxLength="1500"');
    expect(html).toContain("0/1500 characters (minimum 50)");
    expect(html).toContain('id="submission-wanted-support"');
    expect(html).toContain('name="wantedSupport"');
    expect(html).toContain("What do you want from MUGEN?");
    expect(html).toContain("0/1000 characters (minimum 10)");
    expect(html).toContain("Submit project for review");
    expect(html).toContain('role="status"');
    expect(html).toContain('aria-live="polite"');
    expect(html).not.toContain("maintainer of this repository");
  });
});

describe("AdminSubmissionReviewActions", () => {
  it("disables approval until the check has completed and requires a decision message", () => {
    const html = renderToStaticMarkup(
      createElement(AdminSubmissionReviewActions, {
        submissionId: SUBMISSION_ID,
        fullName: "octocat/tool",
        checkState: "queued",
        initialSummary: "",
        initialDifficulty: null,
        initialIssueCount: null,
      }),
    );
    expect(html).toContain('aria-label="Curator decision for octocat/tool"');
    expect(html).toContain('aria-label="Select octocat/tool"');
    expect(html).toContain('aria-label="Reject octocat/tool"');
    expect(html).toContain("Decision message (required)");
    expect(html).toContain('name="message"');
    expect(html).toContain('minLength="5"');
    expect(html).toContain('maxLength="2000"');
    expect(html).toContain("in-app notification");
    expect(html).toContain("The owner receives this message as an in-app notification");
    expect(html).toContain("Selection unlocks after the automated repository check completes.");
    expect(html).toContain("Select &amp; notify owner");
    expect(html).toContain("Reject &amp; notify owner");
    expect(html).toContain("Curated summary (optional)");
    expect(html).toContain("Manual difficulty hint (optional)");
    expect(html).toContain('name="difficultyHintIssueCount"');
    expect(html).toContain("disabled");
    expect(html).toContain('aria-live="polite"');
  });

  it("enables selection and reflects stored summary and difficulty values", () => {
    const html = renderToStaticMarkup(
      createElement(AdminSubmissionReviewActions, {
        submissionId: SUBMISSION_ID,
        fullName: "octocat/tool",
        checkState: "checked",
        initialSummary: "Curated copy",
        initialDifficulty: "hard",
        initialIssueCount: 5,
      }),
    );
    expect(html).toContain("Curated copy");
    expect(html).toContain("Select &amp; notify owner");
    expect(html).toContain("Reject &amp; notify owner");
    expect(html).toContain('value="hard"');
    expect(html).toContain('value="5"');
    expect(html).not.toContain("Selection unlocks");
    expect(html).not.toContain("disabled");
  });
});

describe("AdminSystemActions", () => {
  it("renders ban and unban buttons with the matching label", () => {
    const ban = renderToStaticMarkup(
      createElement(BanUnbanButton, { userId: "u1", login: "octocat", banned: false }),
    );
    expect(ban).toContain(">Ban<");

    const unban = renderToStaticMarkup(
      createElement(BanUnbanButton, { userId: "u1", login: "octocat", banned: true }),
    );
    expect(unban).toContain(">Unban<");
  });

  it("renders the role management form with all roles", () => {
    const html = renderToStaticMarkup(createElement(RoleManagementForm));
    expect(html).toContain('aria-label="Change a user&#x27;s role"');
    expect(html).toContain('name="login"');
    expect(html).toContain('name="role"');
    expect(html).toContain('value="user"');
    expect(html).toContain('value="reviewer"');
    expect(html).toContain('value="admin"');
    expect(html).toContain("Save role");
  });
});

describe("AdminNav", () => {
  it("links admin sections and hides admin-only tools from reviewers", () => {
    const reviewer = renderToStaticMarkup(
      createElement(AdminNav, { current: "submissions", isAdmin: false }),
    );
    expect(reviewer).toContain('href="/admin/submissions"');
    expect(reviewer).toContain('aria-current="page"');
    expect(reviewer).not.toContain('href="/admin"');
    expect(reviewer).not.toContain('href="/admin/review"');
    expect(reviewer).not.toContain('href="/admin/users"');
    expect(reviewer).not.toContain('href="/admin/system"');
    expect(reviewer).not.toContain('href="/admin/activity"');
    expect(reviewer).not.toContain('href="/admin/messages"');

    const admin = renderToStaticMarkup(
      createElement(AdminNav, { current: "system", isAdmin: true }),
    );
    expect(admin).toContain('href="/admin"');
    expect(admin).toContain('href="/admin/review"');
    expect(admin).toContain('href="/admin/users"');
    expect(admin).toContain('href="/admin/system"');
    expect(admin).toContain('href="/admin/activity"');
    expect(admin).toContain('href="/admin/messages"');
    expect(admin).toContain("Site activity");
    expect(admin).toContain("Users &amp; sessions");
  });
});
