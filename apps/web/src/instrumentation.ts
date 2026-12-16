/**
 * Runs once when the Next.js server starts. Validating here makes a missing or
 * malformed web env var fail startup immediately with the variable name.
 */
export async function register(): Promise<void> {
  // NEXT_RUNTIME is framework-provided; it is not application configuration.
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { loadWebEnv } = await import("@osquest/config");
    loadWebEnv();
  }
}
