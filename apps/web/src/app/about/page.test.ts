import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";
import AboutPage from "./page";

describe("AboutPage", () => {
  it("explains the curated network, sharing repos, EXP and in-app notifications", () => {
    const html = renderToString(AboutPage()).replace(/<!-- -->/g, "");
    expect(html).toContain("<h1>About MUGEN</h1>");
    expect(html).toContain("Human curation");
    expect(html).toContain('href="/projects"');
    expect(html).toContain('href="/my-repo"');
    expect(html).toContain('href="/my/submissions"');
    expect(html).toContain("Claims and EXP");
    expect(html).toContain('href="/how-points-work"');
    expect(html).toContain("How EXP works");
    expect(html).toContain("In-app notifications");
    expect(html).toContain('href="/privacy"');
    expect(html).toContain('href="/terms"');
  });
});
