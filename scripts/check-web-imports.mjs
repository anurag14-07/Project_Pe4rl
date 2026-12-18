import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Boundary check: apps/web must never import @osquest/github (visitor requests
 * never call GitHub) or the worker/AI rater. Run by the web lint script; exits
 * 1 on any violation.
 */
const webRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "apps", "web");
const srcRoot = path.join(webRoot, "src");
const FORBIDDEN =
  /[\s'"`(](?:@osquest\/github(?:\/[^'"\s`]*)?|\.\.\/\.\.\/packages\/github[^'"\s`]*|@osquest\/worker(?:\/[^'"\s`]*)?|\.\.\/\.\.\/apps\/worker[^'"\s`]*)/;

function walk(dir) {
  const out = [];
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...walk(full));
    else if (/\.(ts|tsx|js|jsx|mjs)$/.test(entry)) out.push(full);
  }
  return out;
}

const violations = [];
for (const file of walk(srcRoot)) {
  const text = readFileSync(file, "utf8");
  text.split("\n").forEach((line, index) => {
    if (FORBIDDEN.test(line)) {
      violations.push(`${path.relative(webRoot, file)}:${index + 1}: ${line.trim()}`);
    }
  });
}

const pkg = JSON.parse(readFileSync(path.join(webRoot, "package.json"), "utf8"));
const allDeps = { ...pkg.dependencies, ...pkg.devDependencies };
if ("@osquest/github" in allDeps) {
  violations.push("package.json: @osquest/github must not be a web dependency");
}
if ("@osquest/worker" in allDeps) {
  violations.push("package.json: @osquest/worker must not be a web dependency");
}

if (violations.length > 0) {
  console.error("Forbidden GitHub/worker import(s) in apps/web:");
  for (const violation of violations) console.error(`  ${violation}`);
  process.exit(1);
}
console.log("check-web-imports: ok (no @osquest/github or worker usage in apps/web)");
