import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  transpilePackages: ["@osquest/config"],
  // Keep Next.js from generating or rewriting AGENTS.md files; docs are curated by hand.
  agentRules: false,
  experimental: {
    agentUpgrade: false,
  },
};

export default nextConfig;
