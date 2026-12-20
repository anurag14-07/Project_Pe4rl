import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // The dev-tools indicator injects an un-nonced shadow-DOM <style> that our
  // strict nonce CSP blocks, which would expose its hidden a11y description.
  // Errors, runtime overlays, and Insights still appear with the idle badge off.
  devIndicators: false,
  transpilePackages: ["@osquest/config", "@osquest/db", "@osquest/core"],
  // Keep Next.js from generating or rewriting AGENTS.md files; docs are curated by hand.
  agentRules: false,
  experimental: {
    agentUpgrade: false,
  },
  // /how-points-work renders docs/RULES.md from the monorepo root at request time.
  outputFileTracingIncludes: {
    "/how-points-work": ["../../docs/RULES.md"],
  },
};

export default nextConfig;
