import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  reactStrictMode: true,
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
