import { z } from "zod";
import { EnvValidationError } from "./env-error";
import { loadRootEnvFile } from "./load-env";
import { commaSeparatedStringList, type EnvSource, freezeEnv } from "./schema-helpers";

/**
 * Shared GITHUB_TOKENS schema. Used by the required worker config and by the
 * optional loader for opt-in tools such as live tests.
 */
export const githubTokensSchema = commaSeparatedStringList(
  "GITHUB_TOKENS",
  "must be a comma-separated list of GitHub tokens without whitespace",
  /^\S+$/,
);

const githubTokensObjectSchema = z.object({ GITHUB_TOKENS: githubTokensSchema });

function parseSource(source: EnvSource): readonly string[] {
  const raw = source.GITHUB_TOKENS;
  if (raw === undefined || raw.split(",").every((item) => item.trim().length === 0)) {
    return Object.freeze([]);
  }
  const result = githubTokensObjectSchema.safeParse({ GITHUB_TOKENS: raw });
  if (!result.success) {
    throw new EnvValidationError("worker", result.error);
  }
  return freezeEnv(result.data).GITHUB_TOKENS;
}

/**
 * Reads GITHUB_TOKENS for opt-in tooling without requiring the rest of the
 * worker environment (for example DATABASE_URL). Returns a frozen empty list
 * when the variable is unset or blank. Error messages never include values.
 */
export function loadGitHubTokens(source?: EnvSource): readonly string[] {
  if (source === undefined) {
    loadRootEnvFile();
    return parseSource({ GITHUB_TOKENS: process.env.GITHUB_TOKENS });
  }
  return parseSource(source);
}
