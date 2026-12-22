"use client";

import {
  evaluateSubmissionOwnership,
  NOT_REPO_OWNER_MESSAGE,
  parseSubmissionRepoUrl,
  SUBMISSION_PITCH_MAX_LENGTH,
  SUBMISSION_PITCH_MIN_LENGTH,
  SUBMISSION_PROJECT_NAME_MAX_LENGTH,
  SUBMISSION_PROJECT_NAME_MIN_LENGTH,
  SUBMISSION_WANTED_SUPPORT_MAX_LENGTH,
  SUBMISSION_WANTED_SUPPORT_MIN_LENGTH,
  submissionPitchSchema,
  submissionProjectNameSchema,
  submissionWantedSupportSchema,
} from "@osquest/core";
import Link from "next/link";
import { type FormEvent, useEffect, useMemo, useRef, useState } from "react";
import { SUBMISSION_CHECK_LABELS, SUBMISSION_STATUS_LABELS } from "@/lib/submission-display";

const POLL_ACTIVE_MS = 3000;
const POLL_REVIEW_MS = 15_000;

type SubmissionStatus = "pending" | "approved" | "rejected" | "auto_rejected";
type SubmissionCheckState = "queued" | "checking" | "checked" | "failed";

interface FieldValues {
  readonly projectName: string;
  readonly repoUrl: string;
  readonly description: string;
  readonly wantedSupport: string;
}

interface ActiveSubmission {
  readonly id: string;
  readonly fullName: string;
  readonly projectName: string | null;
  readonly status: SubmissionStatus;
  readonly checkState: SubmissionCheckState;
  readonly rejectReason: string | null;
  readonly decisionMessage: string | null;
}

interface Feedback {
  readonly kind: "success" | "error";
  readonly message: string;
}

const EMPTY_VALUES: FieldValues = {
  projectName: "",
  repoUrl: "",
  description: "",
  wantedSupport: "",
};

const SUBMISSION_FIELDS: Readonly<Record<string, string>> = {
  projectName: "Project name",
  repoUrl: "GitHub link",
  description: "Description",
  wantedSupport: "What you want from MUGEN",
};

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function stringOrNull(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function isSubmissionStatus(value: unknown): value is SubmissionStatus {
  return (
    value === "pending" || value === "approved" || value === "rejected" || value === "auto_rejected"
  );
}

function isCheckState(value: unknown): value is SubmissionCheckState {
  return value === "queued" || value === "checking" || value === "checked" || value === "failed";
}

function descriptionMessage(issueMessage: string | undefined): string {
  return (issueMessage ?? "Write a description for the repository.").replace(
    /^Pitch/,
    "Description",
  );
}

/**
 * Instant, GitHub-free validation shared by the live form hints and submit.
 * Ownership compares the repository owner with the signed-in GitHub login
 * (case-insensitive), so organization repositories fail immediately.
 */
function validateFields(
  values: FieldValues,
  submitterLogin: string,
): {
  readonly errors: Readonly<Record<string, string>>;
  readonly normalizedUrl: string | null;
  readonly action: {
    projectName: string;
    repoUrl: string;
    description: string;
    wantedSupport: string;
  } | null;
} {
  const errors: Record<string, string> = {};
  let normalizedUrl: string | null = null;

  const projectName = submissionProjectNameSchema.safeParse(values.projectName);
  if (!projectName.success) {
    errors.projectName = projectName.error.issues[0]?.message ?? "Enter a project name.";
  }

  const trimmedUrl = values.repoUrl.trim();
  if (trimmedUrl.length === 0) {
    errors.repoUrl = "Enter a GitHub repository link.";
  } else {
    const parsed = parseSubmissionRepoUrl({ url: trimmedUrl });
    if (!parsed.ok) {
      errors.repoUrl = parsed.error;
    } else {
      normalizedUrl = parsed.value.normalizedUrl;
      const ownership = evaluateSubmissionOwnership({
        owner: parsed.value.owner,
        submitterLogin,
      });
      if (!ownership.owned) {
        errors.repoUrl = ownership.message ?? NOT_REPO_OWNER_MESSAGE;
      }
    }
  }

  const description = submissionPitchSchema.safeParse(values.description);
  if (!description.success) {
    errors.description = descriptionMessage(description.error.issues[0]?.message);
  }

  const wantedSupport = submissionWantedSupportSchema.safeParse(values.wantedSupport);
  if (!wantedSupport.success) {
    errors.wantedSupport =
      wantedSupport.error.issues[0]?.message ?? "Tell us what you want from MUGEN.";
  }

  return {
    errors,
    normalizedUrl,
    action:
      Object.keys(errors).length === 0 &&
      projectName.success &&
      description.success &&
      wantedSupport.success &&
      normalizedUrl !== null
        ? {
            projectName: projectName.data,
            repoUrl: normalizedUrl,
            description: description.data,
            wantedSupport: wantedSupport.data,
          }
        : null,
  };
}

function errorMessage(
  code: string,
  serverMessage: string | undefined,
  fields: readonly string[],
  httpStatus: number,
): string {
  switch (code) {
    case "unauthenticated":
      return "Your session has expired. Sign in again to submit a repository.";
    case "banned":
      return "Submissions are unavailable for this account.";
    case "not_owner":
      return serverMessage !== undefined && serverMessage.length > 0
        ? serverMessage
        : NOT_REPO_OWNER_MESSAGE;
    case "invalid_body":
    case "invalid_repo_url": {
      if (serverMessage !== undefined && serverMessage.length > 0) return serverMessage;
      const labels = fields.map((field) => SUBMISSION_FIELDS[field] ?? field);
      return labels.length > 0
        ? `Check the form fields: ${labels.join(", ")}.`
        : "Check the form and try again.";
    }
    case "already_pending":
      return "This repository already has a pending submission.";
    case "already_listed":
      return "This repository is already listed on MUGEN.";
    case "limit_reached":
      return serverMessage !== undefined && serverMessage.length > 0
        ? serverMessage
        : "Submission limit reached. Try again later.";
    case "invalid_json":
      return "The request could not be read. Reload the page and try again.";
    case "payload_too_large":
      return "The submission is too large. Shorten the description and try again.";
    case "invalid_origin":
    case "cross_site_request":
    case "invalid_content_type":
    case "method_not_allowed":
      return "The request was blocked for security reasons. Reload the page and try again.";
    case "internal_error":
      return "Something went wrong on the server. Try again.";
    default:
      return `The submission failed (HTTP ${httpStatus}).`;
  }
}

function statusSummary(submission: ActiveSubmission): string {
  switch (submission.status) {
    case "pending":
      if (submission.checkState === "queued") {
        return "Queued — the automated repository check will run shortly.";
      }
      if (submission.checkState === "checking") {
        return "Checking that the repository is public and reachable…";
      }
      if (submission.checkState === "failed") {
        return `Automated repository check failed${
          submission.rejectReason !== null ? `: ${submission.rejectReason}` : "."
        }`;
      }
      return "Automated checks passed; waiting for a curator decision.";
    case "approved":
      return "Selected — your project was approved for the MUGEN catalog.";
    case "rejected":
      return "Not selected this time.";
    case "auto_rejected":
      return submission.rejectReason ?? "This submission was rejected automatically.";
  }
}

function StatusMark({ status }: Readonly<{ status: SubmissionStatus }>) {
  return (
    <span className="claim-status-chip" data-submission-status={status}>
      {SUBMISSION_STATUS_LABELS[status]}
    </span>
  );
}

export interface SubmissionFormProps {
  readonly submitterLogin: string;
}

/**
 * My repo submission form. Validates project name, GitHub link and ownership
 * instantly without touching GitHub, then persists via `/api/submissions` and
 * polls owner-scoped live status from Postgres while the worker checks the
 * repository and a curator decides. Decisions and curator messages arrive in
 * the in-app inbox.
 */
export function SubmissionForm({ submitterLogin }: SubmissionFormProps) {
  const [values, setValues] = useState<FieldValues>(EMPTY_VALUES);
  const [dirty, setDirty] = useState<Record<string, boolean>>({});
  const [attempted, setAttempted] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const [active, setActive] = useState<ActiveSubmission | null>(null);
  const [pollError, setPollError] = useState<string | null>(null);
  const formRef = useRef<HTMLFormElement | null>(null);

  const validation = useMemo(
    () => validateFields(values, submitterLogin),
    [values, submitterLogin],
  );
  const showError = (field: string): string | undefined =>
    attempted || dirty[field] === true ? validation.errors[field] : undefined;

  const activeId = active?.id;
  const activeStatus = active?.status;
  const activeCheckState = active?.checkState;

  useEffect(() => {
    if (activeId === undefined || activeStatus !== "pending" || activeCheckState === "failed") {
      return;
    }
    let cancelled = false;
    let timer: number | undefined;
    const intervalMs = activeCheckState === "checked" ? POLL_REVIEW_MS : POLL_ACTIVE_MS;
    const submissionId = activeId;
    const fallbackStatus: SubmissionStatus = activeStatus;
    const fallbackCheckState: SubmissionCheckState = activeCheckState ?? "queued";

    const poll = async (): Promise<void> => {
      try {
        const response = await fetch(
          `/api/submissions/status?id=${encodeURIComponent(submissionId)}`,
          {
            headers: { accept: "application/json" },
            credentials: "same-origin",
            cache: "no-store",
          },
        );
        if (cancelled) return;
        if (response.status === 401 || response.status === 403) {
          setPollError("Your session ended. Sign in again to see live status.");
          return;
        }
        if (response.status === 404) {
          setPollError("That submission could not be found. Submit again or check My submissions.");
          return;
        }
        if (response.ok) {
          const raw = (await response.json()) as unknown;
          const submission = asRecord(asRecord(raw)?.submission);
          if (submission !== null) {
            const status = isSubmissionStatus(submission.status)
              ? submission.status
              : fallbackStatus;
            const checkState = isCheckState(submission.checkState)
              ? submission.checkState
              : fallbackCheckState;
            setPollError(null);
            setActive((current) =>
              current === null || current.id !== submissionId
                ? current
                : {
                    ...current,
                    status,
                    checkState,
                    rejectReason: stringOrNull(submission.rejectReason),
                    decisionMessage: stringOrNull(submission.decisionMessage),
                  },
            );
          }
        }
      } catch {
        // Transient network failures retry on the next tick.
      }
      if (!cancelled) timer = window.setTimeout(() => void poll(), intervalMs);
    };

    timer = window.setTimeout(() => void poll(), 400);
    return () => {
      cancelled = true;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [activeId, activeStatus, activeCheckState]);

  function updateField(field: keyof FieldValues, value: string): void {
    setValues((current) => ({ ...current, [field]: value }));
    setDirty((current) => ({ ...current, [field]: true }));
    if (feedback?.kind === "error") setFeedback(null);
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (submitting) return;
    setAttempted(true);
    setFeedback(null);
    setPollError(null);
    const checked = validateFields(values, submitterLogin);
    if (checked.action === null) {
      const firstInvalid = Object.keys(checked.errors)[0];
      if (firstInvalid !== undefined) {
        const element = formRef.current?.querySelector<HTMLElement>(`[name="${firstInvalid}"]`);
        element?.focus();
      }
      return;
    }

    setSubmitting(true);
    try {
      const response = await fetch("/api/submissions", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(checked.action),
      });
      let raw: unknown = null;
      try {
        raw = (await response.json()) as unknown;
      } catch {
        raw = null;
      }
      const record = asRecord(raw);
      if (!response.ok || record === null || record.ok !== true) {
        const errorCode = typeof record?.error === "string" ? record.error : "unknown";
        const serverMessage = typeof record?.message === "string" ? record.message : undefined;
        const fields = Array.isArray(record?.fields)
          ? record.fields.filter((field): field is string => typeof field === "string")
          : [];
        setFeedback({
          kind: "error",
          message: errorMessage(errorCode, serverMessage, fields, response.status),
        });
        return;
      }
      const submission = asRecord(record.submission);
      const id = typeof submission?.id === "string" ? submission.id : null;
      const fullName =
        typeof submission?.fullName === "string" ? submission.fullName : checked.action.repoUrl;
      const projectName =
        typeof submission?.projectName === "string"
          ? submission.projectName
          : checked.action.projectName;
      const status = isSubmissionStatus(submission?.status) ? submission.status : "pending";
      const checkState = isCheckState(submission?.checkState) ? submission.checkState : "queued";

      setValues(EMPTY_VALUES);
      setDirty({});
      setAttempted(false);
      setFeedback({
        kind: "success",
        message: `Submitted ${projectName}. We're checking the repository now — live status appears below and the curator decision arrives in your in-app inbox.`,
      });
      if (id !== null) {
        setActive({
          id,
          fullName,
          projectName,
          status,
          checkState,
          rejectReason: null,
          decisionMessage: null,
        });
      }
    } catch {
      setFeedback({
        kind: "error",
        message: "Network error — check your connection and try again.",
      });
    } finally {
      setSubmitting(false);
    }
  }

  const projectNameError = showError("projectName");
  const repoUrlError = showError("repoUrl");
  const descriptionError = showError("description");
  const wantedSupportError = showError("wantedSupport");
  const trimmedUrl = values.repoUrl.trim();
  const urlHint =
    trimmedUrl.length === 0
      ? `Paste https://github.com/${submitterLogin}/your-repo. Only repositories you own can be submitted.`
      : validation.normalizedUrl !== null
        ? `Will be submitted as ${validation.normalizedUrl}.`
        : null;
  const descriptionLength = values.description.trim().length;
  const wantedSupportLength = values.wantedSupport.trim().length;

  return (
    <div className="my-repo-submit">
      <form
        ref={formRef}
        className="submit-form"
        aria-label="Submit your repository"
        onSubmit={handleSubmit}
        noValidate
      >
        <label className="admin-field" htmlFor="submission-project-name">
          <span>Project name</span>
          <input
            id="submission-project-name"
            name="projectName"
            type="text"
            autoComplete="off"
            maxLength={SUBMISSION_PROJECT_NAME_MAX_LENGTH}
            placeholder="What should contributors see?"
            value={values.projectName}
            onChange={(event) => updateField("projectName", event.target.value)}
            aria-invalid={projectNameError !== undefined}
            aria-describedby="submission-project-name-hint"
            required
          />
        </label>
        <p
          id="submission-project-name-hint"
          className={projectNameError !== undefined ? "form-field-error" : "admin-hint"}
          role={projectNameError !== undefined ? "alert" : undefined}
        >
          {projectNameError ??
            `${SUBMISSION_PROJECT_NAME_MIN_LENGTH}–${SUBMISSION_PROJECT_NAME_MAX_LENGTH} characters.`}
        </p>

        <label className="admin-field" htmlFor="submission-repo-url">
          <span>GitHub link</span>
          <input
            id="submission-repo-url"
            name="repoUrl"
            type="url"
            inputMode="url"
            autoComplete="off"
            placeholder={`https://github.com/${submitterLogin}/your-repo`}
            value={values.repoUrl}
            onChange={(event) => updateField("repoUrl", event.target.value)}
            aria-invalid={repoUrlError !== undefined}
            aria-describedby="submission-repo-url-hint"
            required
          />
        </label>
        <p
          id="submission-repo-url-hint"
          className={repoUrlError !== undefined ? "form-field-error" : "admin-hint"}
          role={repoUrlError !== undefined ? "alert" : undefined}
        >
          {repoUrlError ?? urlHint ?? "Use the format https://github.com/owner/repo."}
        </p>

        <label className="admin-field" htmlFor="submission-description">
          <span>Description</span>
          <textarea
            id="submission-description"
            name="description"
            rows={5}
            maxLength={SUBMISSION_PITCH_MAX_LENGTH}
            placeholder="What does the project do, who is it for, and how can a new contributor help?"
            value={values.description}
            onChange={(event) => updateField("description", event.target.value)}
            aria-invalid={descriptionError !== undefined}
            aria-describedby="submission-description-hint"
            required
          />
        </label>
        <p
          id="submission-description-hint"
          className={descriptionError !== undefined ? "form-field-error" : "admin-hint"}
          role={descriptionError !== undefined ? "alert" : undefined}
        >
          {descriptionError ??
            `${descriptionLength}/${SUBMISSION_PITCH_MAX_LENGTH} characters (minimum ${SUBMISSION_PITCH_MIN_LENGTH}).`}
        </p>

        <label className="admin-field" htmlFor="submission-wanted-support">
          <span>What do you want from MUGEN?</span>
          <textarea
            id="submission-wanted-support"
            name="wantedSupport"
            rows={4}
            maxLength={SUBMISSION_WANTED_SUPPORT_MAX_LENGTH}
            placeholder="More contributors, review on a starter issue, documentation help, visibility…"
            value={values.wantedSupport}
            onChange={(event) => updateField("wantedSupport", event.target.value)}
            aria-invalid={wantedSupportError !== undefined}
            aria-describedby="submission-wanted-support-hint"
            required
          />
        </label>
        <p
          id="submission-wanted-support-hint"
          className={wantedSupportError !== undefined ? "form-field-error" : "admin-hint"}
          role={wantedSupportError !== undefined ? "alert" : undefined}
        >
          {wantedSupportError ??
            `${wantedSupportLength}/${SUBMISSION_WANTED_SUPPORT_MAX_LENGTH} characters (minimum ${SUBMISSION_WANTED_SUPPORT_MIN_LENGTH}).`}
        </p>

        <button type="submit" className="btn btn-primary" disabled={submitting}>
          {submitting ? "Submitting…" : "Submit project for review"}
        </button>

        <p
          className={
            feedback === null
              ? "admin-status"
              : feedback.kind === "error"
                ? "admin-status admin-status-error"
                : "admin-status admin-status-success"
          }
          role="status"
          aria-live="polite"
        >
          {feedback?.message ?? ""}
        </p>
      </form>

      {active !== null ? (
        <section className="my-repo-live-status" aria-labelledby="my-repo-live-heading">
          <p className="eyebrow">Live status</p>
          <h3 id="my-repo-live-heading">{active.projectName ?? active.fullName}</h3>
          <p className="my-repo-live-row" role="status" aria-live="polite">
            <StatusMark status={active.status} />
            <span className="my-repo-live-summary">{statusSummary(active)}</span>
          </p>
          {active.status === "pending" ? (
            <p className="my-repo-live-check mono">
              Repository check: {SUBMISSION_CHECK_LABELS[active.checkState]}
            </p>
          ) : null}
          {active.decisionMessage !== null && active.status !== "pending" ? (
            <p className="my-repo-live-message">
              <strong>Message from the curator:</strong> {active.decisionMessage}
            </p>
          ) : null}
          {active.rejectReason !== null &&
          active.status !== "pending" &&
          active.rejectReason !== active.decisionMessage ? (
            <p className="my-repo-live-message">
              <strong>Reason:</strong> {active.rejectReason}
            </p>
          ) : null}
          {pollError !== null ? (
            <p className="form-field-error" role="alert">
              {pollError}
            </p>
          ) : null}
          <p className="my-repo-live-links">
            <Link href="/my/submissions">View all submissions</Link>
            {active.status !== "pending" || active.checkState === "failed" ? (
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => {
                  setActive(null);
                  setPollError(null);
                  setFeedback(null);
                }}
              >
                Submit another repository
              </button>
            ) : null}
          </p>
        </section>
      ) : null}
    </div>
  );
}
