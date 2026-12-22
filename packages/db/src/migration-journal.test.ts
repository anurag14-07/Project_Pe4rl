import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const journalUrl = new URL("../drizzle/meta/_journal.json", import.meta.url);

describe("migration journal", () => {
  it("keeps migration timestamps strictly increasing so Drizzle never skips a pending file", async () => {
    const raw = await readFile(fileURLToPath(journalUrl), "utf8");
    const journal = JSON.parse(raw) as {
      entries: Array<{ idx: number; when: number; tag: string }>;
    };

    expect(journal.entries.length).toBeGreaterThan(0);
    journal.entries.forEach((entry, position) => {
      expect(entry.idx).toBe(position);
      const previous = journal.entries[position - 1];
      if (previous !== undefined) {
        expect(entry.when, `${entry.tag} must be newer than ${previous.tag}`).toBeGreaterThan(
          previous.when,
        );
      }
    });
  });
});
