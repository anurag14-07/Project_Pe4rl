import { describe, expect, it } from "vitest";
import { countMentionedFiles, MENTIONED_FILES_MAX } from "./mentioned-files";

describe("countMentionedFiles", () => {
  it("returns zero for null, undefined, empty and non-path text", () => {
    expect(countMentionedFiles(null)).toBe(0);
    expect(countMentionedFiles(undefined)).toBe(0);
    expect(countMentionedFiles("")).toBe(0);
    expect(countMentionedFiles("No files here, just prose.")).toBe(0);
  });

  it("counts path-like references in plain text and code, once each", () => {
    const body = [
      "Update `src/app.ts` and ./src/app.ts.",
      "Also check packages/web/page.tsx:42:5 and `packages/web/page.tsx#L2`.",
      "```ts",
      "import x from './src/lib/util.ts';",
      "```",
    ].join("\n");

    expect(countMentionedFiles(body)).toBe(3);
  });

  it("normalizes leading ./ and /, backslashes, line suffixes and trailing punctuation", () => {
    const body =
      "`/src/a.ts`, `./src/a.ts`, `src\\a.ts`, `src/a.ts:12:3`, `src/a.ts?plain=1`, `src/a.ts#L4`.";
    expect(countMentionedFiles(body)).toBe(1);
  });

  it("keeps case-sensitive deduplication", () => {
    expect(countMentionedFiles("README.md and readme.md")).toBe(2);
  });

  it("allows any extension on a slash path but only allow-listed extensions for bare filenames", () => {
    expect(countMentionedFiles("src/file.custom and README.md and package.json")).toBe(3);
    expect(countMentionedFiles("file.custom, example.com, archive.xyz")).toBe(0);
    expect(countMentionedFiles("src/components/Button")).toBe(0);
  });

  it("excludes URLs while still counting path text used as link labels", () => {
    const body = [
      "See https://example.com/src/remote.ts and www.example.org/docs/readme.md.",
      "[src/local.ts](https://example.com/remote.ts)",
      "<https://example.com/a.ts>",
    ].join("\n");

    expect(countMentionedFiles(body)).toBe(1);
  });

  it("excludes issue references, versions, dates and slash prose", () => {
    expect(countMentionedFiles("#123 GH-456 v1.2.3 1.2.3 2026/12/18 and/or")).toBe(0);
  });

  it("rejects denied product names and Latin abbreviations", () => {
    const denied = [
      "Node.js",
      "Next.js",
      "Vue.js",
      "Express.js",
      "Three.js",
      "Nuxt.js",
      "React.js",
      ".NET",
      "e.g.",
      "i.e.",
    ];
    for (const denylisted of denied) {
      expect(countMentionedFiles(`Use ${denylisted} for this.`), denylisted).toBe(0);
    }
  });

  it("does not count directory paths or trailing slash paths", () => {
    expect(countMentionedFiles("src/components/Button and src/components/")).toBe(0);
  });

  it("caps the count at 20 distinct paths", () => {
    const body = Array.from({ length: 50 }, (_, index) => `src/file-${index}.ts`).join("\n");
    expect(MENTIONED_FILES_MAX).toBe(20);
    expect(countMentionedFiles(body)).toBe(20);
  });
});
