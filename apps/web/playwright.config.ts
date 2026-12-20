import { defineConfig } from "@playwright/test";

const PORT = 3100;
// Next 16 builds route-handler request URLs from its own hostname (`localhost`
// for `next start`), not the Host header. Keep the browser on `localhost` so
// Auth.js callback URLs and cookies share one origin during local E2E runs.
const baseURL = process.env.PLAYWRIGHT_BASE_URL ?? `http://localhost:${PORT}`;

export default defineConfig({
  testDir: "./tests",
  timeout: 60_000,
  workers: 1,
  use: { baseURL },
  ...(process.env.PLAYWRIGHT_BASE_URL
    ? {}
    : {
        webServer: {
          // The mock preload intercepts server-side GitHub OAuth token/userinfo
          // calls for the mocked-OAuth claim E2E (tests/mock-github-fetch.mjs).
          command: `pnpm build && pnpm exec node --import ./tests/mock-github-fetch.mjs node_modules/next/dist/bin/next start -p ${PORT}`,
          url: baseURL,
          reuseExistingServer: true,
          timeout: 600_000,
        },
      }),
});
