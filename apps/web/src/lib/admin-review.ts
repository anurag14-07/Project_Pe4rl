import {
  approveRepo,
  type Database,
  deferRepo,
  dismissRepo,
  overrideRepo,
  type RepoReviewRecord,
} from "@osquest/db";
import { z } from "zod";

/**
 * Admin review HTTP boundary: CSRF/origin checks, body limits, zod validation
 * of the action union and mapping of `@osquest/db` typed results to statuses.
 * Pure helpers are exported for unit tests; only `executeAdminReviewAction`
 * touches the database (through the typed query helpers).
 */

export const ADMIN_REVIEW_MAX_BODY_BYTES = 8192;
const MAX_REASON_LENGTH = 1000;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const uuidSchema = z.string().regex(UUID_PATTERN, "must be a UUID");
const reasonSchema = z.string().trim().min(1).max(MAX_REASON_LENGTH);

// ---------------------------------------------------------------------------
// Request boundary (CSRF, content type, body size)
// ---------------------------------------------------------------------------

export type AdminMutationRequestError =
  "method_not_allowed" | "invalid_content_type" | "invalid_origin" | "cross_site_request";

export type AdminMutationRequestCheck =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly status: 403 | 405 | 415;
      readonly error: AdminMutationRequestError;
    };

export interface AdminMutationRequestInput {
  readonly method: string;
  readonly requestUrl: string;
  readonly siteUrl: string;
  readonly origin: string | null;
  readonly host: string | null;
  readonly secFetchSite: string | null;
  readonly contentType: string | null;
}

function requestFailure<T extends string>(status: 403 | 405 | 415, error: T) {
  return { ok: false as const, status, error };
}

/** Strict Origin-header parser: scheme://host[:port] only, no path/credentials. */
function parseOriginHeader(value: string): string | null {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    if (url.username !== "" || url.password !== "") return null;
    if (url.pathname !== "/" || url.search !== "" || url.hash !== "") return null;
    return url.origin;
  } catch {
    return null;
  }
}

/** Derives the origin of an absolute URL (which may include a path/query). */
function originOfUrl(value: string): string | null {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    if (url.username !== "" || url.password !== "") return null;
    return url.origin === "null" ? null : url.origin;
  } catch {
    return null;
  }
}

/**
 * Validates that a state-changing admin request is a same-origin JSON POST.
 * Requires Origin to match the Host header and either the request origin or
 * `SITE_URL`, and rejects any `Sec-Fetch-Site` value other than same-origin.
 */
export function validateAdminMutationRequest(
  input: AdminMutationRequestInput,
): AdminMutationRequestCheck {
  if (input.method.toUpperCase() !== "POST") {
    return requestFailure(405, "method_not_allowed");
  }

  const mediaType = (input.contentType ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
  if (mediaType !== "application/json") {
    return requestFailure(415, "invalid_content_type");
  }

  const rawOrigin = (input.origin ?? "").trim();
  if (rawOrigin === "" || rawOrigin.toLowerCase() === "null") {
    return requestFailure(403, "invalid_origin");
  }
  const origin = parseOriginHeader(rawOrigin);
  if (origin === null || origin !== rawOrigin.toLowerCase()) {
    return requestFailure(403, "invalid_origin");
  }

  if (input.secFetchSite !== null && input.secFetchSite.trim().toLowerCase() !== "same-origin") {
    return requestFailure(403, "cross_site_request");
  }

  const requestOrigin = originOfUrl(input.requestUrl);
  if (requestOrigin === null) {
    return requestFailure(403, "invalid_origin");
  }

  const host = (input.host ?? "").trim().toLowerCase();
  if (host === "") {
    return requestFailure(403, "invalid_origin");
  }
  let originHost: string;
  try {
    originHost = new URL(origin).host.toLowerCase();
  } catch {
    return requestFailure(403, "invalid_origin");
  }
  if (originHost !== host) {
    return requestFailure(403, "invalid_origin");
  }

  const siteOrigin = originOfUrl(input.siteUrl);
  if (origin !== requestOrigin && (siteOrigin === null || origin !== siteOrigin)) {
    return requestFailure(403, "invalid_origin");
  }

  return { ok: true };
}

export type ReadJsonBodyResult =
  | { readonly ok: true; readonly value: unknown }
  | {
      readonly ok: false;
      readonly status: 400 | 413;
      readonly error: "invalid_json" | "payload_too_large";
    };

export async function readJsonBody(
  request: Request,
  maxBytes: number = ADMIN_REVIEW_MAX_BODY_BYTES,
): Promise<ReadJsonBodyResult> {
  const declared = request.headers.get("content-length");
  if (declared !== null) {
    const declaredBytes = Number(declared);
    if (Number.isFinite(declaredBytes) && declaredBytes > maxBytes) {
      return { ok: false, status: 413, error: "payload_too_large" };
    }
  }
  const text = await request.text();
  if (new TextEncoder().encode(text).byteLength > maxBytes) {
    return { ok: false, status: 413, error: "payload_too_large" };
  }
  try {
    return { ok: true, value: JSON.parse(text) as unknown };
  } catch {
    return { ok: false, status: 400, error: "invalid_json" };
  }
}

// ---------------------------------------------------------------------------
// Action validation
// ---------------------------------------------------------------------------

export type AdminReviewAction =
  | { readonly action: "approve"; readonly repoId: string; readonly reason?: string }
  | { readonly action: "dismiss"; readonly repoId: string; readonly reason: string }
  | {
      readonly action: "defer";
      readonly repoId: string;
      readonly reason: string;
      readonly deferUntil: string;
    }
  | {
      readonly action: "override";
      readonly repoId: string;
      readonly decision: "approved" | "dismissed";
      readonly reason: string;
    };

export type ParseAdminReviewActionResult =
  | { readonly ok: true; readonly action: AdminReviewAction }
  | { readonly ok: false; readonly fields: readonly string[] };

/**
 * Validates the JSON body for `/api/admin/review` against the discriminated
 * action union. `now` is injected so "deferUntil must be in the future" is
 * deterministic in tests and matches the database helper's check.
 */
export function parseAdminReviewAction(
  input: unknown,
  now: Date = new Date(),
): ParseAdminReviewActionResult {
  const approveSchema = z
    .object({
      action: z.literal("approve"),
      repoId: uuidSchema,
      reason: z.string().trim().max(MAX_REASON_LENGTH).optional(),
    })
    .strict();
  const dismissSchema = z
    .object({
      action: z.literal("dismiss"),
      repoId: uuidSchema,
      reason: reasonSchema,
    })
    .strict();
  const deferSchema = z
    .object({
      action: z.literal("defer"),
      repoId: uuidSchema,
      reason: reasonSchema,
      deferUntil: z.iso
        .datetime({ offset: true })
        .refine((value) => Date.parse(value) > now.getTime(), "deferUntil must be in the future"),
    })
    .strict();
  const overrideSchema = z
    .object({
      action: z.literal("override"),
      repoId: uuidSchema,
      decision: z.enum(["approved", "dismissed"]),
      reason: reasonSchema,
    })
    .strict();

  const schema = z.discriminatedUnion("action", [
    approveSchema,
    dismissSchema,
    deferSchema,
    overrideSchema,
  ]);
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    const fields = [
      ...new Set(parsed.error.issues.map((issue) => issue.path.join(".") || "(root)")),
    ];
    return { ok: false, fields };
  }
  const data = parsed.data;
  if (data.action === "approve") {
    return {
      ok: true,
      action: {
        action: "approve",
        repoId: data.repoId,
        ...(data.reason !== undefined && data.reason.length > 0 ? { reason: data.reason } : {}),
      },
    };
  }
  if (data.action === "dismiss") {
    return { ok: true, action: { action: "dismiss", repoId: data.repoId, reason: data.reason } };
  }
  if (data.action === "defer") {
    return {
      ok: true,
      action: {
        action: "defer",
        repoId: data.repoId,
        reason: data.reason,
        deferUntil: new Date(data.deferUntil).toISOString(),
      },
    };
  }
  return {
    ok: true,
    action: {
      action: "override",
      repoId: data.repoId,
      decision: data.decision,
      reason: data.reason,
    },
  };
}

// ---------------------------------------------------------------------------
// Execution + HTTP result mapping
// ---------------------------------------------------------------------------

export type AdminReviewKind = "approved" | "dismissed" | "deferred" | "overridden" | "already";

export interface AdminReviewSuccessBody {
  readonly ok: true;
  readonly kind: AdminReviewKind;
  readonly repo: RepoReviewRecord;
  readonly outboxQueued?: boolean;
}

export interface AdminReviewErrorBody {
  readonly ok: false;
  readonly error: string;
  readonly message?: string;
}

export interface AdminReviewOutcome {
  readonly status: number;
  readonly body: AdminReviewSuccessBody | AdminReviewErrorBody;
}

export interface ExecuteAdminReviewInput {
  readonly db: Database;
  readonly action: AdminReviewAction;
  readonly actorId: string;
  readonly now: Date;
}

function success(
  kind: AdminReviewKind,
  repo: RepoReviewRecord,
  options: { readonly outboxQueued?: boolean } = {},
): AdminReviewOutcome {
  return {
    status: 200,
    body: {
      ok: true,
      kind,
      repo,
      ...(options.outboxQueued !== undefined ? { outboxQueued: options.outboxQueued } : {}),
    },
  };
}

function failure(status: number, error: string, message?: string): AdminReviewOutcome {
  return {
    status,
    body: { ok: false, error, ...(message !== undefined ? { message } : {}) },
  };
}

function actorFailure(kind: "actor_not_found" | "actor_forbidden"): AdminReviewOutcome {
  return kind === "actor_not_found"
    ? failure(401, "unauthenticated", "Your session is no longer valid. Sign in again.")
    : failure(403, "forbidden", "You do not have permission to review repositories.");
}

export async function executeAdminReviewAction({
  db,
  action,
  actorId,
  now,
}: ExecuteAdminReviewInput): Promise<AdminReviewOutcome> {
  if (action.action === "approve") {
    const result = await approveRepo(db, {
      repoId: action.repoId,
      actorId,
      now,
      ...(action.reason !== undefined ? { reason: action.reason } : {}),
    });
    switch (result.kind) {
      case "approved":
        return success("approved", result.repo, { outboxQueued: true });
      case "already":
        return success("already", result.repo);
      case "not_found":
        return failure(404, "not_found", "Repository not found.");
      case "actor_not_found":
      case "actor_forbidden":
        return actorFailure(result.kind);
      case "dismissed_requires_override":
        return failure(
          409,
          "dismissed_requires_override",
          "This repository was dismissed. Use override with a reason to approve it.",
        );
      case "removed":
        return failure(409, "removed", "Removed repositories cannot be approved.");
    }
  }

  if (action.action === "dismiss") {
    const result = await dismissRepo(db, {
      repoId: action.repoId,
      actorId,
      reason: action.reason,
      now,
    });
    switch (result.kind) {
      case "dismissed":
        return success("dismissed", result.repo);
      case "already":
        return success("already", result.repo);
      case "not_found":
        return failure(404, "not_found", "Repository not found.");
      case "actor_not_found":
      case "actor_forbidden":
        return actorFailure(result.kind);
    }
  }

  if (action.action === "defer") {
    const result = await deferRepo(db, {
      repoId: action.repoId,
      actorId,
      reason: action.reason,
      deferUntil: new Date(action.deferUntil),
      now,
    });
    switch (result.kind) {
      case "deferred":
        return success("deferred", result.repo);
      case "already":
        return success("already", result.repo);
      case "not_found":
        return failure(404, "not_found", "Repository not found.");
      case "actor_not_found":
      case "actor_forbidden":
        return actorFailure(result.kind);
      case "conflict":
        return failure(409, "conflict", result.reason);
    }
  }

  const result = await overrideRepo(db, {
    repoId: action.repoId,
    actorId,
    decision: action.decision,
    reason: action.reason,
    now,
  });
  switch (result.kind) {
    case "overridden":
      return success("overridden", result.repo, { outboxQueued: result.outboxQueued });
    case "already":
      return success("already", result.repo);
    case "not_found":
      return failure(404, "not_found", "Repository not found.");
    case "actor_not_found":
    case "actor_forbidden":
      return actorFailure(result.kind);
    case "removed":
      return failure(409, "removed", "Removed repositories cannot be approved.");
  }
}
