import {
  createOrGetDiscoveryRequest,
  type Database,
  type DiscoveryRequestDetail,
  type DiscoveryRequestItem,
  type DiscoveryRequestRecord,
  getLatestDiscoveryRequest,
} from "@osquest/db";
import { z } from "zod";
import {
  DEFAULT_MAX_JSON_BODY_BYTES,
  type MutationRequestCheck,
  type MutationRequestError,
  type MutationRequestInput,
  type ReadJsonBodyResult,
  readBoundedJsonBody,
  validateSameOriginJsonMutation,
} from "./http-boundary";

/**
 * Admin repository discovery HTTP boundary.
 *
 * Web requests only create or reuse a durable queued discovery request and read
 * the latest request/result rows; they never call GitHub. The worker claims the
 * request and performs the actual search with the shared quality gates.
 */

export const ADMIN_DISCOVERY_MAX_BODY_BYTES = DEFAULT_MAX_JSON_BODY_BYTES;

export type AdminDiscoveryRequestError = MutationRequestError;
export type AdminDiscoveryRequestCheck = MutationRequestCheck;
export type AdminDiscoveryRequestInput = MutationRequestInput;
export type { ReadJsonBodyResult };

export const validateAdminDiscoveryMutation = validateSameOriginJsonMutation;

export function readDiscoveryJsonBody(
  request: Request,
  maxBytes: number = ADMIN_DISCOVERY_MAX_BODY_BYTES,
): Promise<ReadJsonBodyResult> {
  return readBoundedJsonBody(request, maxBytes);
}

// ---------------------------------------------------------------------------
// Action validation
// ---------------------------------------------------------------------------

export type ParseAdminDiscoveryActionResult =
  { readonly ok: true } | { readonly ok: false; readonly fields: readonly string[] };

const emptyObjectSchema = z.object({}).strict();

/** `POST /api/admin/discovery` accepts only an empty JSON object. */
export function parseAdminDiscoveryAction(input: unknown): ParseAdminDiscoveryActionResult {
  const parsed = emptyObjectSchema.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      fields: [...new Set(parsed.error.issues.map((issue) => issue.path.join(".") || "(root)"))],
    };
  }
  return { ok: true };
}

// ---------------------------------------------------------------------------
// Response views (JSON-safe; no Date objects or internal actor ids)
// ---------------------------------------------------------------------------

export type AdminDiscoveryRequestStatus = DiscoveryRequestRecord["status"];

export interface AdminDiscoveryRequestSummary {
  readonly id: string;
  readonly status: AdminDiscoveryRequestStatus;
  readonly requestedAt: string;
  readonly startedAt: string | null;
  readonly finishedAt: string | null;
  readonly resultLimit: number;
  readonly stats: Record<string, unknown>;
  readonly errorMessage: string | null;
}

export interface AdminDiscoveryView {
  readonly request: AdminDiscoveryRequestSummary;
  readonly items: readonly DiscoveryRequestItem[];
}

export function toAdminDiscoveryRequestSummary(
  record: DiscoveryRequestRecord,
): AdminDiscoveryRequestSummary {
  return {
    id: record.id,
    status: record.status,
    requestedAt: record.requestedAt.toISOString(),
    startedAt: record.startedAt?.toISOString() ?? null,
    finishedAt: record.finishedAt?.toISOString() ?? null,
    resultLimit: record.resultLimit,
    stats: record.stats,
    errorMessage: record.errorMessage,
  };
}

export function toAdminDiscoveryView(detail: DiscoveryRequestDetail): AdminDiscoveryView {
  return {
    request: toAdminDiscoveryRequestSummary(detail.request),
    items: detail.items,
  };
}

// ---------------------------------------------------------------------------
// Execution + HTTP result mapping
// ---------------------------------------------------------------------------

export type AdminDiscoveryKind = "created" | "existing";

export interface AdminDiscoverySuccessBody {
  readonly ok: true;
  readonly kind: AdminDiscoveryKind;
  readonly request: AdminDiscoveryRequestSummary;
}

export interface AdminDiscoveryErrorBody {
  readonly ok: false;
  readonly error: string;
  readonly message?: string;
}

export type AdminDiscoveryOutcome =
  | { readonly status: 200; readonly body: AdminDiscoverySuccessBody }
  | { readonly status: 401 | 403; readonly body: AdminDiscoveryErrorBody };

export interface ExecuteAdminDiscoveryRequestInput {
  readonly db: Database;
  readonly actorId: string;
  readonly now: Date;
}

export async function executeAdminDiscoveryRequest({
  db,
  actorId,
  now,
}: ExecuteAdminDiscoveryRequestInput): Promise<AdminDiscoveryOutcome> {
  const result = await createOrGetDiscoveryRequest(db, { actorId, now });
  switch (result.kind) {
    case "created":
    case "existing":
      return {
        status: 200,
        body: {
          ok: true,
          kind: result.kind,
          request: toAdminDiscoveryRequestSummary(result.request),
        },
      };
    case "actor_not_found":
      return {
        status: 401,
        body: {
          ok: false,
          error: "unauthenticated",
          message: "Your session is no longer valid. Sign in again.",
        },
      };
    case "actor_forbidden":
      return {
        status: 403,
        body: {
          ok: false,
          error: "forbidden",
          message: "Only administrators can find repositories.",
        },
      };
  }
}

export interface AdminDiscoveryStatusBody {
  readonly ok: true;
  readonly latest: AdminDiscoveryView | null;
}

export interface AdminDiscoveryLookupOutcome {
  readonly status: 200;
  readonly body: AdminDiscoveryStatusBody;
}

/** Latest discovery request + candidates for the admin panel/status poller. */
export async function loadAdminDiscovery(db: Database): Promise<AdminDiscoveryLookupOutcome> {
  const detail = await getLatestDiscoveryRequest(db);
  return {
    status: 200,
    body: { ok: true, latest: detail === null ? null : toAdminDiscoveryView(detail) },
  };
}
