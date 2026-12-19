"use client";

import { parseSubmissionRepoUrl } from "@osquest/core";
import Link from "next/link";
import { type FormEvent, useMemo, useState } from "react";

const PITCH_MIN_LENGTH = 50;
const PITCH_MAX_LENGTH = 1500;
const SUBMISSION_FIELDS: Readonly<Record<string, string>> = {
  repoUrl: "Repository URL",
  pitch: "Pitch",
  submitterDeclaredMaintainer: "Maintainer checkbox",
};

interface Feedback {
  readonly kind: "success" | "error";
  readonly message: string;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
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
      return "This repository is already listed on OSQuest.";
    case "limit_reached":
      return serverMessage !== undefined && serverMessage.length > 0
        ? serverMessage
        : "Submission limit reached. Try again later.";
    case "invalid_json":
      return "The request could not be read. Reload the page and try again.";
    case "payload_too_large":
      return "The submission is too large. Shorten the pitch and try again.";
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

export function SubmissionForm() {
  const [repoUrl, setRepoUrl] = useState("");
  const [pitch, setPitch] = useState("");
  const [maintainer, setMaintainer] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const trimmedUrl = repoUrl.trim();
  const parsedUrl = useMemo(
    () => (trimmedUrl.length === 0 ? null : parseSubmissionRepoUrl({ url: trimmedUrl })),
    [trimmedUrl],
  );
  const trimmedPitch = pitch.trim();
  const pitchLength = trimmedPitch.length;

  function validate(): {
    repoUrl: string;
    pitch: string;
    errors: Record<string, string>;
  } {
    const errors: Record<string, string> = {};
    const url = trimmedUrl.length === 0 ? null : parseSubmissionRepoUrl({ url: trimmedUrl });
    if (trimmedUrl.length === 0) {
      errors.repoUrl = "Enter a public GitHub repository URL.";
    } else if (url === null || !url.ok) {
      errors.repoUrl = url?.error ?? "Use the format https://github.com/owner/repo.";
    }
    if (pitchLength === 0) {
      errors.pitch = "Write a pitch for the repository.";
    } else if (pitchLength < PITCH_MIN_LENGTH) {
      errors.pitch = `Pitch must be at least ${PITCH_MIN_LENGTH} characters (${pitchLength} so far).`;
    } else if (pitchLength > PITCH_MAX_LENGTH) {
      errors.pitch = `Pitch must be at most ${PITCH_MAX_LENGTH} characters.`;
    }
    return {
      repoUrl: url !== null && url.ok ? url.value.normalizedUrl : "",
      pitch: trimmedPitch,
      errors,
    };
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (submitting) return;
    setFeedback(null);
    const checked = validate();
    setFieldErrors(checked.errors);
    if (Object.keys(checked.errors).length > 0) return;

    setSubmitting(true);
    try {
      const response = await fetch("/api/submissions", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          repoUrl: checked.repoUrl,
          pitch: checked.pitch,
          submitterDeclaredMaintainer: maintainer,
        }),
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
      const fullName =
        submission !== null && typeof submission.fullName === "string"
          ? submission.fullName
          : checked.repoUrl;
      setRepoUrl("");
      setPitch("");
      setMaintainer(false);
      setFieldErrors({});
      setFeedback({
        kind: "success",
        message: `Submitted ${fullName}. Automated repository checks run shortly; track the decision on My submissions.`,
      });
    } catch {
      setFeedback({
        kind: "error",
        message: "Network error — check your connection and try again.",
      });
    } finally {
      setSubmitting(false);
    }
  }

  const urlHint =
    trimmedUrl.length === 0
      ? "Public repository URL in the form https://github.com/owner/repo."
      : parsedUrl !== null && parsedUrl.ok
        ? `Will be submitted as ${parsedUrl.value.normalizedUrl}.`
        : null;

  return (
    <form
      className="submit-form"
      aria-label="Submit a repository"
      onSubmit={handleSubmit}
      noValidate
    >
      <label className="admin-field" htmlFor="submission-repo-url">
        <span>GitHub repository URL</span>
        <input
          id="submission-repo-url"
          name="repoUrl"
          type="url"
          inputMode="url"
          autoComplete="off"
          placeholder="https://github.com/owner/repo"
          value={repoUrl}
          onChange={(event) => {
            setRepoUrl(event.target.value);
            if (fieldErrors.repoUrl !== undefined) {
              setFieldErrors(({ repoUrl: _removed, ...rest }) => rest);
            }
          }}
          aria-invalid={fieldErrors.repoUrl !== undefined}
          aria-describedby="submission-repo-url-hint"
          required
        />
      </label>
      <p
        id="submission-repo-url-hint"
        className={fieldErrors.repoUrl !== undefined ? "form-field-error" : "admin-hint"}
        role={fieldErrors.repoUrl !== undefined ? "alert" : undefined}
      >
        {fieldErrors.repoUrl ?? urlHint ?? "Use the format https://github.com/owner/repo."}
      </p>

      <label className="admin-field" htmlFor="submission-pitch">
        <span>Pitch — why should we list this?</span>
        <textarea
          id="submission-pitch"
          name="pitch"
          rows={6}
          maxLength={PITCH_MAX_LENGTH}
          placeholder="Explain what the project does, why contributors should join, and how newcomers can start."
          value={pitch}
          onChange={(event) => {
            setPitch(event.target.value);
            if (fieldErrors.pitch !== undefined) {
              setFieldErrors(({ pitch: _removed, ...rest }) => rest);
            }
          }}
          aria-invalid={fieldErrors.pitch !== undefined}
          aria-describedby="submission-pitch-hint"
          required
        />
      </label>
      <p
        id="submission-pitch-hint"
        className={fieldErrors.pitch !== undefined ? "form-field-error" : "admin-hint"}
        role={fieldErrors.pitch !== undefined ? "alert" : undefined}
      >
        {fieldErrors.pitch ??
          `${pitchLength}/${PITCH_MAX_LENGTH} characters (minimum ${PITCH_MIN_LENGTH}).`}
      </p>

      <label className="submit-checkbox">
        <input
          type="checkbox"
          name="maintainer"
          checked={maintainer}
          onChange={(event) => setMaintainer(event.target.checked)}
        />
        <span>I am a maintainer of this repository (optional)</span>
      </label>

      <button type="submit" className="btn btn-primary" disabled={submitting}>
        {submitting ? "Submitting…" : "Submit for review"}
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
      {feedback?.kind === "success" ? (
        <p>
          <Link className="btn" href="/my/submissions">
            View my submissions
          </Link>
        </p>
      ) : null}
    </form>
  );
}
