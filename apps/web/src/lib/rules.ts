import { readFile } from "node:fs/promises";
import path from "node:path";

/** Reads docs/RULES.md from the monorepo root (traced into the build; see next.config). */
export async function readRulesMarkdown(): Promise<string> {
  const candidates = [
    path.join(process.cwd(), "..", "..", "docs", "RULES.md"),
    path.join(process.cwd(), "docs", "RULES.md"),
  ];
  for (const candidate of candidates) {
    try {
      return await readFile(/*turbopackIgnore: true*/ candidate, "utf8");
    } catch {
      // try the next location
    }
  }
  return "# OSQuest rules\n\nThe rules document is unavailable in this deployment.";
}
