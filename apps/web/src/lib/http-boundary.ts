/**
 * Shared HTTP boundary helpers for state-changing JSON routes: strict
 * same-origin/CSRF validation, bounded JSON body reading. Pure functions with
 * no framework imports so they can be unit-tested directly.
 */

export const DEFAULT_MAX_JSON_BODY_BYTES = 8192;

export type MutationRequestError =
  "method_not_allowed" | "invalid_content_type" | "invalid_origin" | "cross_site_request";

export type MutationRequestCheck =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly status: 403 | 405 | 415;
      readonly error: MutationRequestError;
    };

export interface MutationRequestInput {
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
 * Validates that a state-changing request is a same-origin JSON POST.
 * Requires Origin to match the Host header and either the request origin or
 * `SITE_URL`, and rejects any `Sec-Fetch-Site` value other than same-origin.
 */
export function validateSameOriginJsonMutation(input: MutationRequestInput): MutationRequestCheck {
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

export interface JsonErrorResponseOptions {
  readonly extraHeaders?: HeadersInit;
  readonly body?: unknown;
  readonly cacheControl?: string;
}

/**
 * Generic no-store JSON response for same-origin routes. Defaults to the
 * shared `{ ok: false, error }` error shape.
 */
export function jsonErrorResponse(
  status: number,
  error: string,
  options: JsonErrorResponseOptions = {},
): Response {
  const headers = new Headers(options.extraHeaders);
  headers.set("cache-control", options.cacheControl ?? "no-store");
  headers.set("content-type", "application/json");
  return new Response(JSON.stringify(options.body ?? { ok: false, error }), {
    status,
    headers,
  });
}

/** 429 response with a stable Retry-After header derived from the DB bucket. */
export function rateLimitedResponse(retryAfterSeconds: number): Response {
  const seconds = Math.max(1, Math.ceil(retryAfterSeconds));
  return jsonErrorResponse(429, "rate_limited", {
    extraHeaders: { "retry-after": String(seconds) },
  });
}

export async function readBoundedJsonBody(
  request: Request,
  maxBytes: number = DEFAULT_MAX_JSON_BODY_BYTES,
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
