import { describe, expect, it } from "vitest";
import { GET } from "./route";

describe("GET /submit", () => {
  it("permanently redirects to /my-repo", () => {
    const response = GET(new Request("https://mugen.test/submit?ref=old"));
    expect(response.status).toBe(301);
    expect(response.headers.get("location")).toBe("https://mugen.test/my-repo");
  });
});
