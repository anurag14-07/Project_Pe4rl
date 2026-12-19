"use client";

import { useRouter } from "next/navigation";
import { type FormEvent, useState } from "react";

type UserRole = "user" | "reviewer" | "admin";

interface Feedback {
  readonly kind: "success" | "error";
  readonly message: string;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function errorMessage(code: string, fields: readonly string[], httpStatus: number): string {
  switch (code) {
    case "unauthenticated":
      return "Your session has expired. Sign in again.";
    case "forbidden":
      return "Only administrators can manage users.";
    case "target_not_found":
      return "User not found. Check the GitHub login.";
    case "cannot_target_self":
      return "You cannot ban or unban yourself.";
    case "cannot_modify_self":
      return "You cannot change your own role.";
    case "invalid_body":
      return fields.length > 0
        ? `Check the form fields: ${fields.join(", ")}.`
        : "Check the form and try again.";
    case "invalid_json":
      return "The request could not be read. Reload the page and try again.";
    case "payload_too_large":
      return "The request is too large.";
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

async function postSystemAction(
  payload: Record<string, unknown>,
): Promise<
  { readonly ok: true; readonly kind: string } | { readonly ok: false; readonly message: string }
> {
  try {
    const response = await fetch("/api/admin/system", {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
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
      const fields = Array.isArray(record?.fields)
        ? record.fields.filter((field): field is string => typeof field === "string")
        : [];
      return {
        ok: false,
        message: errorMessage(errorCode, fields, response.status),
      };
    }
    return { ok: true, kind: typeof record.kind === "string" ? record.kind : "" };
  } catch {
    return { ok: false, message: "Network error — check your connection and try again." };
  }
}

export function BanUnbanButton({
  userId,
  login,
  banned,
}: Readonly<{ userId: string; login: string; banned: boolean }>) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [feedback, setFeedback] = useState<Feedback | null>(null);

  async function handleClick(): Promise<void> {
    if (pending) return;
    setPending(true);
    setFeedback(null);
    const action = banned ? "unban" : "ban";
    const result = await postSystemAction({ action, userId });
    if (!result.ok) {
      setFeedback({ kind: "error", message: result.message });
      setPending(false);
      return;
    }
    setFeedback({
      kind: "success",
      message:
        result.kind === "already"
          ? `No change — ${login} was already ${banned ? "unbanned" : "banned"}.`
          : banned
            ? `${login} was unbanned.`
            : `${login} was banned.`,
    });
    setPending(false);
    router.refresh();
  }

  return (
    <span className="admin-inline-action">
      <button type="button" className="btn btn-small" disabled={pending} onClick={handleClick}>
        {pending ? (banned ? "Unbanning…" : "Banning…") : banned ? "Unban" : "Ban"}
      </button>
      {feedback !== null ? (
        <span
          className={
            feedback.kind === "error"
              ? "admin-status admin-status-error"
              : "admin-status admin-status-success"
          }
          role="status"
          aria-live="polite"
        >
          {feedback.message}
        </span>
      ) : null}
    </span>
  );
}

export function RoleManagementForm() {
  const router = useRouter();
  const [login, setLogin] = useState("");
  const [role, setRole] = useState<UserRole>("reviewer");
  const [pending, setPending] = useState(false);
  const [feedback, setFeedback] = useState<Feedback | null>(null);

  async function handleSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (pending) return;
    const trimmedLogin = login.trim();
    if (trimmedLogin.length === 0) {
      setFeedback({ kind: "error", message: "Enter the user's GitHub login." });
      return;
    }
    setPending(true);
    setFeedback(null);
    const result = await postSystemAction({
      action: "set_role",
      login: trimmedLogin,
      role,
    });
    if (!result.ok) {
      setFeedback({ kind: "error", message: result.message });
      setPending(false);
      return;
    }
    setFeedback({
      kind: "success",
      message:
        result.kind === "already"
          ? `No change — ${trimmedLogin} already has the ${role} role.`
          : `Saved role for ${trimmedLogin}: ${role}.`,
    });
    setLogin("");
    setPending(false);
    router.refresh();
  }

  return (
    <form
      className="admin-form admin-role-form"
      aria-label="Change a user's role"
      onSubmit={handleSubmit}
    >
      <div className="admin-role-fields">
        <label className="admin-field">
          GitHub login
          <input
            type="text"
            name="login"
            autoComplete="off"
            maxLength={100}
            value={login}
            onChange={(event) => setLogin(event.target.value)}
            placeholder="octocat"
            required
          />
        </label>
        <label className="admin-field">
          Role
          <select
            name="role"
            value={role}
            onChange={(event) => setRole(event.target.value as UserRole)}
          >
            <option value="user">User</option>
            <option value="reviewer">Reviewer</option>
            <option value="admin">Admin (must also be allow-listed)</option>
          </select>
        </label>
        <button type="submit" className="btn btn-primary" disabled={pending}>
          {pending ? "Saving…" : "Save role"}
        </button>
      </div>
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
