// Preloaded ONLY by Playwright's webServer (`node --import`) so the OAuth
// claim flow can run end to end without contacting GitHub. Intercepts the two
// server-side GitHub OAuth calls (token exchange + userinfo) with deterministic
// fixtures. Never loaded by `pnpm dev`, `pnpm build`, `pnpm start` or tests.
const realFetch = globalThis.fetch.bind(globalThis);

const MOCK_TOKEN_RESPONSE = {
  access_token: "e2e-mock-oauth-token",
  token_type: "bearer",
  scope: "read:user",
};

const MOCK_USER = {
  id: 990001,
  login: "e2e-claimer",
  name: "E2E Claimer",
  avatar_url: "https://avatars.githubusercontent.com/u/990001",
  email: null,
};

globalThis.fetch = async (input, init) => {
  const rawUrl = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    return realFetch(input, init);
  }

  if (url.origin === "https://github.com" && url.pathname === "/login/oauth/access_token") {
    return new Response(JSON.stringify(MOCK_TOKEN_RESPONSE), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }

  if (url.origin === "https://api.github.com" && url.pathname === "/user") {
    return new Response(JSON.stringify(MOCK_USER), {
      status: 200,
      headers: {
        "content-type": "application/json",
        "x-oauth-scopes": "read:user",
      },
    });
  }

  return realFetch(input, init);
};
