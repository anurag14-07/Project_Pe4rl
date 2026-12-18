/**
 * Pure helpers for counting distinct path-like file references in raw issue
 * bodies. Counting happens before storage truncation so references near the
 * end of a long body are not lost.
 *
 * Counting rule (also documented in docs/DECISIONS.md):
 * - URLs and e-mail addresses are removed first.
 * - Tokens are case-sensitive after normalization of slashes and leading
 *   "./" or "/" prefixes.
 * - A token with a slash counts when its final segment has a file extension.
 * - A bare filename counts only when its extension is in the explicit
 *   allow-list below.
 * - Known product names and Latin abbreviations are denied.
 * - Line/column suffixes, query strings, fragments and trailing punctuation
 *   are stripped before deduplication.
 * - The result is capped at 20 distinct paths.
 */

export const MENTIONED_FILES_MAX = 20;

const URL_OR_EMAIL_PATTERN =
  /\b(?:(?:https?|ftp):\/\/[^\s<>()]+|www\.[^\s<>()]+|[\w.+-]+@[\w.-]+\.[A-Za-z]{2,})/gi;
const TOKEN_PATTERN = /[A-Za-z0-9_.\-/\\:@#?&=%+~]+/g;

const BARE_FILE_EXTENSIONS: ReadonlySet<string> = new Set([
  "astro",
  "bash",
  "bat",
  "babelrc",
  "c",
  "cc",
  "cfg",
  "cjs",
  "cmd",
  "conf",
  "cpp",
  "cs",
  "csproj",
  "css",
  "cxx",
  "dart",
  "editorconfig",
  "env",
  "eslintrc",
  "fish",
  "fs",
  "fsproj",
  "go",
  "gql",
  "gradle",
  "graphql",
  "groovy",
  "h",
  "hh",
  "hpp",
  "hcl",
  "htm",
  "html",
  "ini",
  "java",
  "js",
  "json",
  "jsonc",
  "jsx",
  "kt",
  "kts",
  "less",
  "lock",
  "lua",
  "m",
  "markdown",
  "md",
  "mdx",
  "mjs",
  "mm",
  "nix",
  "npmrc",
  "nvmrc",
  "php",
  "pl",
  "plist",
  "pm",
  "prettierrc",
  "properties",
  "proto",
  "ps1",
  "py",
  "pyi",
  "r",
  "rb",
  "rs",
  "rst",
  "sass",
  "sbt",
  "scala",
  "scss",
  "sh",
  "sln",
  "sql",
  "svelte",
  "swift",
  "tf",
  "tfvars",
  "toml",
  "ts",
  "tsx",
  "txt",
  "vb",
  "vbproj",
  "vue",
  "xml",
  "yaml",
  "yml",
  "zsh",
]);

const DENIED_TOKENS: ReadonlySet<string> = new Set([
  "node.js",
  "next.js",
  "vue.js",
  "express.js",
  "three.js",
  "nuxt.js",
  "react.js",
  ".net",
  "e.g.",
  "e.g",
  "i.e.",
  "i.e",
]);

const EXTENSION_PATTERN = /\.([A-Za-z][A-Za-z0-9_-]{0,15})$/;

function normalizeCandidate(raw: string): string | null {
  let token = raw.replace(/\\/g, "/");
  if (token.startsWith("//")) return null;
  token = token.replace(/[?#].*$/, "");
  token = token.replace(/:\d+(?::\d+)?$/, "");
  token = token.replace(/^(?:\.\/|\/)+/, "");
  token = token.replace(/\/{2,}/g, "/");
  token = token.replace(/[.,;:!?]+$/, "");
  if (token.length === 0 || token.endsWith("/")) return null;
  return token;
}

/**
 * Count distinct path-like file references in a raw issue body.
 *
 * @example
 * countMentionedFiles("Fix typo in `src/app.ts`.") === 1;
 * countMentionedFiles(null) === 0;
 */
export function countMentionedFiles(body: string | null | undefined): number {
  if (body === null || body === undefined || body.length === 0) return 0;

  const scrubbed = body.replace(URL_OR_EMAIL_PATTERN, " ");
  const seen = new Set<string>();
  for (const match of scrubbed.matchAll(TOKEN_PATTERN)) {
    const token = normalizeCandidate(match[0]);
    if (token === null || DENIED_TOKENS.has(token.toLowerCase())) continue;
    const extensionMatch = EXTENSION_PATTERN.exec(token);
    if (extensionMatch === null) continue;
    const hasSlash = token.includes("/");
    const extension = extensionMatch[1];
    if (extension === undefined) continue;
    if (!hasSlash && !BARE_FILE_EXTENSIONS.has(extension.toLowerCase())) continue;
    seen.add(token);
    if (seen.size >= MENTIONED_FILES_MAX) break;
  }
  return seen.size;
}
