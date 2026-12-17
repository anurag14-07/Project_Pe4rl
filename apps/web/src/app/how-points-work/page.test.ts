import { renderToString } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

// Avoids loading/validating the full web env just for canonical URLs in metadata.
vi.mock("@/lib/site", () => ({
  canonicalUrl: (path: string) => `http://localhost${path}`,
  pageTitle: (page: string) => `${page} · OSQuest`,
}));

import HowPointsWorkPage from "./page";

describe("HowPointsWorkPage", () => {
  it("renders the rules document without duplicate React key warnings", async () => {
    expect(process.env.NODE_ENV).toBe("development");
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const element = await HowPointsWorkPage();
      const html = renderToString(element);
      expect(html).toContain("How points work");
      expect(html).toContain("Issue difficulty");

      const duplicateKeyWarnings = errorSpy.mock.calls
        .map((call) => call.map((arg) => String(arg)).join(" "))
        .filter((message) => /same key|duplicate key/i.test(message));
      expect(duplicateKeyWarnings).toEqual([]);
    } finally {
      errorSpy.mockRestore();
    }
  });
});
