"use client";

import {
  ADMIN_MESSAGE_MAX_LENGTH,
  ADMIN_MESSAGE_MIN_LENGTH,
  adminMessageBodySchema,
} from "@osquest/core";
import { useRouter } from "next/navigation";
import { type FormEvent, useState } from "react";

type Audience = "all" | "user";

interface Feedback {
  readonly kind: "success" | "error";
  readonly message: string;
}

const GITHUB_LOGIN_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/;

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
      return "Your session has expired. Sign in again to send messages.";
    case "forbidden":
      return "Only administrators can send messages.";
    case "target_not_found":
      return serverMessage ?? "No active MUGEN member found with that GitHub username.";
    case "invalid_body": {
      if (fields.includes("targetLogin")) {
        return "Enter a valid GitHub username to message.";
      }
      if (fields.includes("body")) {
        return `Write a message of ${ADMIN_MESSAGE_MIN_LENGTH}-${ADMIN_MESSAGE_MAX_LENGTH} characters.`;
      }
      return serverMessage !== undefined && serverMessage.length > 0
        ? serverMessage
        : "Check the form and try again.";
    }
    case "invalid_json":
      return "The request could not be read. Reload the page and try again.";
    case "payload_too_large":
      return "The message is too long.";
    case "rate_limited":
      return "Too many admin actions right now. Wait a moment and try again.";
    case "invalid_origin":
    case "cross_site_request":
    case "invalid_content_type":
    case "method_not_allowed":
      return "The request was blocked for security reasons. Reload the page and try again.";
    case "internal_error":
      return "Something went wrong on the server. Try again.";
    default:
      return `The request failed (HTTP ${httpStatus}).`;
  }
}

/**
 * Admin in-app message composer. Sends a broadcast to every active member or a
 * direct message to one GitHub username. Delivery creates notification inbox
 * rows only.
 */
export function AdminMessagesForm({
  initialTargetLogin,
}: Readonly<{ initialTargetLogin?: string | undefined }>) {
  const router = useRouter();
  const prefilledTarget = initialTargetLogin?.trim() ?? "";
  const [audience, setAudience] = useState<Audience>(prefilledTarget.length > 0 ? "user" : "all");
  const [targetLogin, setTargetLogin] = useState(prefilledTarget);
  const [body, setBody] = useState("");
  const [pending, setPending] = useState(false);
  const [feedback, setFeedback] = useState<Feedback | null>(null);

  async function handleSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (pending) return;
    setFeedback(null);

    const trimmedLogin = targetLogin.trim();
    if (audience === "user") {
      if (trimmedLogin.length === 0) {
        setFeedback({ kind: "error", message: "Enter the GitHub username to message." });
        return;
      }
      if (!GITHUB_LOGIN_PATTERN.test(trimmedLogin)) {
        setFeedback({ kind: "error", message: "Enter a valid GitHub username." });
        return;
      }
    }

    const parsedBody = adminMessageBodySchema.safeParse(body);
    if (!parsedBody.success) {
      setFeedback({
        kind: "error",
        message:
          parsedBody.error.issues[0]?.message ??
          `Message must be at least ${ADMIN_MESSAGE_MIN_LENGTH} characters.`,
      });
      return;
    }

    setPending(true);
    try {
      const response = await fetch("/api/admin/messages", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          audience,
          ...(audience === "user" ? { targetLogin: trimmedLogin } : {}),
          body: parsedBody.data,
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
      const recipientCount = typeof record.recipientCount === "number" ? record.recipientCount : 0;
      setBody("");
      setTargetLogin("");
      setFeedback({
        kind: "success",
        message:
          audience === "all"
            ? `Message sent to ${recipientCount} ${recipientCount === 1 ? "member" : "members"}. It appears in their in-app notification inbox.`
            : `Message sent to @${trimmedLogin}. It appears in their in-app notification inbox.`,
      });
      router.refresh();
    } catch {
      setFeedback({
        kind: "error",
        message: "Network error — check your connection and try again.",
      });
    } finally {
      setPending(false);
    }
  }

  const bodyLength = body.trim().length;

  return (
    <form className="admin-form" aria-label="Send an in-app message" onSubmit={handleSubmit}>
      <fieldset className="admin-field">
        <legend>Audience</legend>
        <label className="submit-checkbox">
          <input
            type="radio"
            name="audience"
            value="all"
            checked={audience === "all"}
            onChange={() => setAudience("all")}
          />
          Everyone on MUGEN
        </label>
        <label className="submit-checkbox">
          <input
            type="radio"
            name="audience"
            value="user"
            checked={audience === "user"}
            onChange={() => setAudience("user")}
          />
          One GitHub user
        </label>
      </fieldset>

      {audience === "user" ? (
        <label className="admin-field">
          GitHub username
          <input
            type="text"
            name="targetLogin"
            required
            autoComplete="off"
            maxLength={39}
            placeholder="octocat"
            value={targetLogin}
            onChange={(event) => setTargetLogin(event.target.value)}
          />
        </label>
      ) : null}

      <label className="admin-field">
        Message
        <textarea
          name="body"
          required
          rows={5}
          minLength={ADMIN_MESSAGE_MIN_LENGTH}
          maxLength={ADMIN_MESSAGE_MAX_LENGTH}
          value={body}
          onChange={(event) => setBody(event.target.value)}
          placeholder="Write the message members will see in their MUGEN inbox."
        />
      </label>
      <p className="admin-hint">
        {bodyLength}/{ADMIN_MESSAGE_MAX_LENGTH} characters (minimum {ADMIN_MESSAGE_MIN_LENGTH}).
        Delivered in-app only.
      </p>

      <button type="submit" className="btn btn-primary" disabled={pending}>
        {pending ? "Sending…" : "Send in-app message"}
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
  );
}
