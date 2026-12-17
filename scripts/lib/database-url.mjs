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

/**
 * Decides whether `pnpm db:reset:local` may drop and recreate the local
 * Docker databases. Allowed only when DATABASE_URL is present and points at
 * a loopback host, and TEST_DATABASE_URL (when set) also points at loopback.
 * The returned reason names the offending variable only; no URL, host or
 * credential ever appears in it.
 *
 * @param {{ databaseUrl?: unknown, testDatabaseUrl?: unknown }} input
 * @returns {{ allowed: boolean, reason: string }}
 */
export function localResetDecision({ databaseUrl, testDatabaseUrl } = {}) {
  const databaseClass = classifyDatabaseUrl(databaseUrl);
  if (databaseClass === DATABASE_URL_CLASS.unknown) {
    return {
      allowed: false,
      reason: "DATABASE_URL is missing or not a valid postgres URL; refusing to reset.",
    };
  }
  if (databaseClass === DATABASE_URL_CLASS.remote) {
    return {
      allowed: false,
      reason:
        "DATABASE_URL does not point at localhost; refusing to reset. " +
        "Point it at the local Docker Postgres (see .env.example) to use this command.",
    };
  }

  const testClass = classifyDatabaseUrl(testDatabaseUrl);
  if (testClass === DATABASE_URL_CLASS.remote) {
    return {
      allowed: false,
      reason:
        "TEST_DATABASE_URL does not point at localhost; refusing to reset. " +
        "The reset drops the local test database, so a remote test URL is never touched.",
    };
  }
  if (testClass === DATABASE_URL_CLASS.unknown) {
    const testIsSet = typeof testDatabaseUrl === "string" && testDatabaseUrl.trim().length > 0;
    if (testIsSet) {
      return {
        allowed: false,
        reason: "TEST_DATABASE_URL is set but not a valid postgres URL; refusing to reset.",
      };
    }
    // Unset test URL is fine: the local test database is still recreated.
  }

  return { allowed: true, reason: "Local Docker Postgres confirmed." };
}
