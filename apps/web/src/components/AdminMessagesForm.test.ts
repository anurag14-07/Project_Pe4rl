import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => undefined }),
}));

import { AdminMessagesForm } from "./AdminMessagesForm";

describe("AdminMessagesForm", () => {
  it("renders accessible broadcast/direct-message controls and a character hint", () => {
    const html = renderToStaticMarkup(createElement(AdminMessagesForm, {}));
    expect(html).toContain('aria-label="Send an in-app message"');
    expect(html).toContain("Audience");
    expect(html).toContain("Everyone on MUGEN");
    expect(html).toContain("One GitHub user");
    expect(html).toContain('value="all"');
    expect(html).toContain('value="user"');
    expect(html).toContain('name="body"');
    expect(html).toContain('minLength="5"');
    expect(html).toContain('maxLength="2000"');
    expect(html).toContain("Delivered in-app only");
    expect(html).toContain("Send in-app message");
    expect(html).toContain('role="status"');
    expect(html).not.toContain('name="targetLogin"');
    expect(html).not.toContain("style=");
  });

  it("pre-selects a direct message and fills the target login when provided", () => {
    const html = renderToStaticMarkup(
      createElement(AdminMessagesForm, { initialTargetLogin: "octocat" }),
    );
    expect(html).toContain('value="user"');
    expect(html).toContain('name="targetLogin"');
    expect(html).toContain('value="octocat"');
    expect(html).toContain("checked");
  });
});
