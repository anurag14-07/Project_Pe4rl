/**
 * Pure helper for scripts/dev.mjs: decides whether DATABASE_URL points at a
 * database that `docker compose` is responsible for.
 *
 * The value itself is never returned, logged or embedded in an error: only the
 * classification leaves this module.
 */

export const DATABASE_URL_CLASS = Object.freeze({
  local: "local",
  remote: "remote",
  unknown: "unknown",
});

// Loopback addresses only. Anything else (a hosted provider, a LAN host, a
// container name) is not something docker-compose.yml publishes.
const LOCAL_HOSTNAMES = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

const POSTGRES_PROTOCOLS = new Set(["postgres:", "postgresql:"]);

/**
 * @param {unknown} value
 * @returns {"local" | "remote" | "unknown"}
 */
export function classifyDatabaseUrl(value) {
  if (typeof value !== "string" || value.trim().length === 0) {
    return DATABASE_URL_CLASS.unknown;
  }

  let url;
  try {
    url = new URL(value.trim());
  } catch {
    return DATABASE_URL_CLASS.unknown;
  }

  if (!POSTGRES_PROTOCOLS.has(url.protocol) || url.hostname.length === 0) {
    return DATABASE_URL_CLASS.unknown;
  }

  // WHATWG URL keeps the brackets on IPv6 hosts, so "[::1]" is the realistic form.
  return LOCAL_HOSTNAMES.has(url.hostname.toLowerCase())
    ? DATABASE_URL_CLASS.local
    : DATABASE_URL_CLASS.remote;
}
