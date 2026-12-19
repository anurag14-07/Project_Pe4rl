/**
 * Callback/redirect URL validation shared by the login interstitial and the
 * Auth.js `redirect` callback. Only same-origin internal paths are accepted;
 * every open-redirect shape (absolute external URLs, protocol-relative URLs,
 * backslash tricks, encoded leading slashes, `javascript:` and other schemes)
 * is rejected and falls back to a safe internal default.
 */

const MAX_CALLBACK_LENGTH = 2048;
const INTERNAL_BASE = "https://internal.invalid";

function hasControlCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

/**
 * Accepts a same-origin relative path such as `/claims?status=active` and
 * returns its normalized form (`pathname + search + hash`). Returns null for
 * anything that could navigate off-origin or is malformed.
 */
export function normalizeInternalCallbackUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  if (value.length === 0 || value.length > MAX_CALLBACK_LENGTH) return null;
  if (value !== value.trim()) return null;
  if (hasControlCharacter(value)) return null;
  if (!value.startsWith("/") || value.startsWith("//")) return null;
  if (value.includes("\\")) return null;

  const pathOnly = value.split(/[?#]/, 1)[0] ?? "";
  let decodedPath: string;
  try {
    decodedPath = decodeURIComponent(pathOnly);
  } catch {
    return null;
  }
  if (decodedPath.startsWith("//") || decodedPath.includes("\\")) return null;

  let parsed: URL;
  try {
    parsed = new URL(value, INTERNAL_BASE);
  } catch {
    return null;
  }
  if (parsed.origin !== INTERNAL_BASE) return null;
  if (parsed.protocol !== "https:") return null;
  if (!parsed.pathname.startsWith("/") || parsed.pathname.startsWith("//")) return null;
  return `${parsed.pathname}${parsed.search}${parsed.hash}`;
}

/** Validates a callback URL for the login page, falling back when unsafe. */
export function safeCallbackUrl(value: unknown, fallback: string): string {
  const normalized = normalizeInternalCallbackUrl(value);
  if (normalized !== null) return normalized;
  return normalizeInternalCallbackUrl(fallback) ?? "/";
}

/**
 * Auth.js `redirect` callback policy. Relative internal paths are resolved
 * against the site origin; absolute URLs are allowed only when their origin
 * matches `baseUrl`. Everything else falls back to `baseUrl`.
 */
export function resolveAuthRedirect(url: string, baseUrl: string): string {
  let base: URL;
  try {
    base = new URL(baseUrl);
  } catch {
    return "/";
  }
  if (base.protocol !== "https:" && base.protocol !== "http:") {
    return "/";
  }

  const relative = normalizeInternalCallbackUrl(url);
  if (relative !== null) {
    return new URL(relative, base.origin).toString();
  }

  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return baseUrl;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return baseUrl;
  }
  if (parsed.username !== "" || parsed.password !== "") {
    return baseUrl;
  }
  if (parsed.origin !== base.origin) {
    return baseUrl;
  }
  return parsed.toString();
}
