import { loadWebEnv } from "./web-schema";

/**
 * Frozen web configuration, validated when `@osquest/config/web` is imported.
 * Throws EnvValidationError naming every missing or malformed variable.
 */
export const webEnv = loadWebEnv();
