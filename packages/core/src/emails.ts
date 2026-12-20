import { z } from "zod";
import { submissionRepoFactsSchema } from "./submissions";

/**
 * Pure HTML/text transactional email templates for submission notifications.
 * The web app and worker only persist the rendered output in email_deliveries
 * and send it through Resend; nothing here performs I/O.
 *
 * Security: never put approve/reject links in email. Every dynamic value is
 * HTML-escaped, and URLs are validated as http(s) before rendering.
 */

export const EMAIL_EVENTS = ["curator_pending", "approved", "rejected", "auto_rejected"] as const;
export type EmailEvent = (typeof EMAIL_EVENTS)[number];
export const emailEventSchema = z.enum(EMAIL_EVENTS);

export interface RenderedEmail {
  readonly subject: string;
  readonly html: string;
  readonly text: string;
}

const safeUrlSchema = z
  .string()
  .url()
  .refine((value) => {
    const protocol = new URL(value).protocol;
    return protocol === "https:" || protocol === "http:";
  }, "must be an http(s) URL");

const safeTextSchema = z.string().min(1).max(5000);

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function renderHtmlDocument(title: string, bodyHtml: string): string {
  return [
    "<!doctype html>",
    '<html lang="en">',
    "<head>",
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${escapeHtml(title)}</title>`,
    "</head>",
    '<body style="margin:0;padding:24px;background:#f6f7f9;color:#16181d;font-family:system-ui,-apple-system,Segoe UI,sans-serif;line-height:1.5;">',
    '<main style="max-width:640px;margin:0 auto;background:#ffffff;border:1px solid #d9dde5;border-radius:12px;padding:24px;">',
    bodyHtml,
    "</main>",
    "</body>",
    "</html>",
  ].join("\n");
}

function paragraph(text: string): string {
  return `<p style="margin:0 0 12px;">${escapeHtml(text)}</p>`;
}

function link(url: string, label: string): string {
  const safeUrl = safeUrlSchema.parse(url);
  return `<a href="${escapeHtml(safeUrl)}">${escapeHtml(label)}</a>`;
}

function factsHtml(facts: z.infer<typeof submissionRepoFactsSchema>): string {
  const rows: Array<[string, string]> = [
    ["Repository", facts.fullName],
    ["License", facts.licenseSpdx ?? "none"],
    ["Stars", String(facts.stars)],
    ["Forks", String(facts.forks)],
    ["Open issues", String(facts.openIssuesCount)],
    ["Language", facts.primaryLanguage ?? "unknown"],
    ["Last push", facts.pushedAt ?? "never"],
    ["Archived", facts.isArchived ? "yes" : "no"],
    ["Fork", facts.isFork ? "yes" : "no"],
    ["README", facts.readmePresent ? "present" : "missing"],
  ];
  const body = rows
    .map(
      ([label, value]) =>
        `<tr><th scope="row" style="text-align:left;padding:4px 12px 4px 0;color:#5a6170;font-weight:600;">${escapeHtml(label)}</th><td style="padding:4px 0;">${escapeHtml(value)}</td></tr>`,
    )
    .join("\n");
  return `<table style="border-collapse:collapse;margin:0 0 16px;font-size:14px;">${body}</table>`;
}

function factsText(facts: z.infer<typeof submissionRepoFactsSchema>): string {
  return [
    `Repository: ${facts.fullName}`,
    `License: ${facts.licenseSpdx ?? "none"}`,
    `Stars: ${facts.stars}`,
    `Forks: ${facts.forks}`,
    `Open issues: ${facts.openIssuesCount}`,
    `Language: ${facts.primaryLanguage ?? "unknown"}`,
    `Last push: ${facts.pushedAt ?? "never"}`,
    `Archived: ${facts.isArchived ? "yes" : "no"}`,
    `Fork: ${facts.isFork ? "yes" : "no"}`,
    `README: ${facts.readmePresent ? "present" : "missing"}`,
  ].join("\n");
}

// ---------------------------------------------------------------------------
// Curator notification
// ---------------------------------------------------------------------------

export const submissionCuratorEmailInputSchema = z
  .object({
    submissionId: z.string().uuid(),
    repoUrl: safeUrlSchema,
    facts: submissionRepoFactsSchema,
    pitch: z.string().min(1).max(5000),
    submitterLogin: safeTextSchema,
    submitterIsOwner: z.boolean().nullable(),
    submitterDeclaredMaintainer: z.boolean(),
    reviewUrl: safeUrlSchema,
  })
  .strict();
export type SubmissionCuratorEmailInput = z.input<typeof submissionCuratorEmailInputSchema>;

/**
 * Email the curator about a new pending submission. Includes repo link, key
 * facts, pitch, submitter login/ownership and a login-required review link.
 * Deliberately contains NO approve/reject links.
 */
export function renderSubmissionCuratorEmail(input: SubmissionCuratorEmailInput): RenderedEmail {
  const data = submissionCuratorEmailInputSchema.parse(input);
  const ownerLabel =
    data.submitterIsOwner === true
      ? "GitHub reports the submitter is the repository owner"
      : data.submitterIsOwner === false
        ? "GitHub reports the submitter is not the repository owner"
        : "Submitter ownership is unknown (no GitHub token was available)";
  const subject = `New repository submission: ${data.facts.fullName}`;
  const bodyHtml = [
    '<h1 style="margin:0 0 16px;font-size:22px;">New repository submission</h1>',
    paragraph(`Repository: ${data.facts.fullName}`),
    paragraph(`GitHub: ${data.repoUrl}`),
    paragraph(`Submitter: @${data.submitterLogin}`),
    paragraph(
      `${ownerLabel}. Declared maintainer: ${data.submitterDeclaredMaintainer ? "yes" : "no"}.`,
    ),
    factsHtml(data.facts),
    '<h2 style="margin:16px 0 8px;font-size:16px;">Pitch</h2>',
    paragraph(data.pitch),
    paragraph(
      "Review in the admin queue (GitHub login required). Approve or reject only from the review page.",
    ),
    `<p style="margin:0 0 12px;">${link(data.reviewUrl, "Open submission review")}</p>`,
    `<p style="margin:0;color:#5a6170;font-size:13px;">Submission ID: ${escapeHtml(data.submissionId)}</p>`,
  ].join("\n");
  const text = [
    "New repository submission",
    "",
    `Repository: ${data.facts.fullName}`,
    `GitHub: ${data.repoUrl}`,
    `Submitter: @${data.submitterLogin}`,
    `${ownerLabel}. Declared maintainer: ${data.submitterDeclaredMaintainer ? "yes" : "no"}.`,
    "",
    factsText(data.facts),
    "",
    "Pitch:",
    data.pitch,
    "",
    "Review in the admin queue (GitHub login required):",
    data.reviewUrl,
    "",
    `Submission ID: ${data.submissionId}`,
  ].join("\n");
  return { subject, html: renderHtmlDocument(subject, bodyHtml), text };
}

// ---------------------------------------------------------------------------
// Submitter decision / auto-reject notification
// ---------------------------------------------------------------------------

export const submissionDecisionEmailInputSchema = z
  .object({
    submissionId: z.string().uuid(),
    event: emailEventSchema.exclude(["curator_pending"]),
    repoUrl: safeUrlSchema,
    repoFullName: safeTextSchema,
    submitterLogin: safeTextSchema,
    reason: z.string().max(5000).nullable(),
    curatedSummary: z.string().max(10_000).nullable(),
    submissionsUrl: safeUrlSchema,
  })
  .strict();
export type SubmissionDecisionEmailInput = z.input<typeof submissionDecisionEmailInputSchema>;

/** Render the submitter email for approved, rejected and auto-rejected outcomes. */
export function renderSubmissionDecisionEmail(input: SubmissionDecisionEmailInput): RenderedEmail {
  const data = submissionDecisionEmailInputSchema.parse(input);

  if (data.event === "approved") {
    const subject = `Your submission was approved: ${data.repoFullName}`;
    const bodyHtml = [
      '<h1 style="margin:0 0 16px;font-size:22px;">Submission approved</h1>',
      paragraph(`Good news: ${data.repoFullName} has been approved and listed on OSQuest.`),
      paragraph(`Repository: ${data.repoUrl}`),
      ...(data.curatedSummary === null || data.curatedSummary.trim().length === 0
        ? []
        : [
            '<h2 style="margin:16px 0 8px;font-size:16px;">Curated summary</h2>',
            paragraph(data.curatedSummary),
          ]),
      `<p style="margin:0 0 12px;">${link(data.submissionsUrl, "View your submissions")}</p>`,
      `<p style="margin:0;color:#5a6170;font-size:13px;">Submission ID: ${escapeHtml(data.submissionId)}</p>`,
    ].join("\n");
    const text = [
      "Submission approved",
      "",
      `Good news: ${data.repoFullName} has been approved and listed on OSQuest.`,
      `Repository: ${data.repoUrl}`,
      ...(data.curatedSummary === null || data.curatedSummary.trim().length === 0
        ? []
        : ["", "Curated summary:", data.curatedSummary]),
      "",
      "View your submissions:",
      data.submissionsUrl,
      "",
      `Submission ID: ${data.submissionId}`,
    ].join("\n");
    return { subject, html: renderHtmlDocument(subject, bodyHtml), text };
  }

  if (data.event === "auto_rejected") {
    const reason = data.reason ?? "The repository did not meet the automatic quality gates.";
    const subject = `Submission needs changes before review: ${data.repoFullName}`;
    const bodyHtml = [
      '<h1 style="margin:0 0 16px;font-size:22px;">Submission automatically declined</h1>',
      paragraph(
        `${data.repoFullName} did not meet the automatic listing gates, so it was not sent to the curator.`,
      ),
      paragraph(`Repository: ${data.repoUrl}`),
      paragraph(`Reason: ${reason}`),
      paragraph("You can address the issue and submit the repository again once it qualifies."),
      `<p style="margin:0 0 12px;">${link(data.submissionsUrl, "View your submissions")}</p>`,
      `<p style="margin:0;color:#5a6170;font-size:13px;">Submission ID: ${escapeHtml(data.submissionId)}</p>`,
    ].join("\n");
    const text = [
      "Submission automatically declined",
      "",
      `${data.repoFullName} did not meet the automatic listing gates, so it was not sent to the curator.`,
      `Repository: ${data.repoUrl}`,
      `Reason: ${reason}`,
      "You can address the issue and submit the repository again once it qualifies.",
      "",
      "View your submissions:",
      data.submissionsUrl,
      "",
      `Submission ID: ${data.submissionId}`,
    ].join("\n");
    return { subject, html: renderHtmlDocument(subject, bodyHtml), text };
  }

  const reason = data.reason ?? "The curator declined this submission.";
  const subject = `Your submission was not accepted: ${data.repoFullName}`;
  const bodyHtml = [
    '<h1 style="margin:0 0 16px;font-size:22px;">Submission not accepted</h1>',
    paragraph(`The curator reviewed ${data.repoFullName} and did not accept it for listing.`),
    paragraph(`Repository: ${data.repoUrl}`),
    paragraph(`Reason: ${reason}`),
    `<p style="margin:0 0 12px;">${link(data.submissionsUrl, "View your submissions")}</p>`,
    `<p style="margin:0;color:#5a6170;font-size:13px;">Submission ID: ${escapeHtml(data.submissionId)}</p>`,
  ].join("\n");
  const text = [
    "Submission not accepted",
    "",
    `The curator reviewed ${data.repoFullName} and did not accept it for listing.`,
    `Repository: ${data.repoUrl}`,
    `Reason: ${reason}`,
    "",
    "View your submissions:",
    data.submissionsUrl,
    "",
    `Submission ID: ${data.submissionId}`,
  ].join("\n");
  return { subject, html: renderHtmlDocument(subject, bodyHtml), text };
}

// ---------------------------------------------------------------------------
// Part 09 gamification notifications
// ---------------------------------------------------------------------------

export const pointsAwardedEmailInputSchema = z
  .object({
    login: safeTextSchema,
    points: z.number().int().min(1),
    repoFullName: safeTextSchema,
    prNumber: z.number().int().min(1).nullable(),
    pointsUrl: safeUrlSchema,
  })
  .strict();
export type PointsAwardedEmailInput = z.input<typeof pointsAwardedEmailInputSchema>;

/** Render the optional email sent when a merged PR award lands in the ledger. */
export function renderPointsAwardedEmail(input: PointsAwardedEmailInput): RenderedEmail {
  const data = pointsAwardedEmailInputSchema.parse(input);
  const prLabel = data.prNumber === null ? "a merged pull request" : `PR #${data.prNumber}`;
  const subject = `You earned ${data.points} points on OSQuest`;
  const bodyHtml = [
    '<h1 style="margin:0 0 16px;font-size:22px;">Points awarded</h1>',
    paragraph(
      `@${data.login}, your merged work in ${data.repoFullName} (${prLabel}) earned ${data.points} points.`,
    ),
    paragraph(
      "Totals and every ledger row, including reversals, are listed in your points history.",
    ),
    `<p style="margin:0 0 12px;">${link(data.pointsUrl, "View your points history")}</p>`,
  ].join("\n");
  const text = [
    "Points awarded",
    "",
    `@${data.login}, your merged work in ${data.repoFullName} (${prLabel}) earned ${data.points} points.`,
    "Totals and every ledger row, including reversals, are listed in your points history.",
    "",
    "View your points history:",
    data.pointsUrl,
  ].join("\n");
  return { subject, html: renderHtmlDocument(subject, bodyHtml), text };
}

export const decorationUnlockedEmailInputSchema = z
  .object({
    login: safeTextSchema,
    decorationName: safeTextSchema,
    decorationDescription: z.string().min(1).max(2000),
    profileUrl: safeUrlSchema,
  })
  .strict();
export type DecorationUnlockedEmailInput = z.input<typeof decorationUnlockedEmailInputSchema>;

/** Render the optional email sent when a deterministic decoration rule unlocks. */
export function renderDecorationUnlockedEmail(input: DecorationUnlockedEmailInput): RenderedEmail {
  const data = decorationUnlockedEmailInputSchema.parse(input);
  const subject = `Decoration unlocked: ${data.decorationName}`;
  const bodyHtml = [
    '<h1 style="margin:0 0 16px;font-size:22px;">Decoration unlocked</h1>',
    paragraph(`@${data.login}, you unlocked ${data.decorationName}.`),
    paragraph(data.decorationDescription),
    paragraph("Equip it from your profile settings."),
    `<p style="margin:0 0 12px;">${link(data.profileUrl, "Open your profile")}</p>`,
  ].join("\n");
  const text = [
    "Decoration unlocked",
    "",
    `@${data.login}, you unlocked ${data.decorationName}.`,
    data.decorationDescription,
    "Equip it from your profile settings.",
    "",
    "Open your profile:",
    data.profileUrl,
  ].join("\n");
  return { subject, html: renderHtmlDocument(subject, bodyHtml), text };
}
