import { loadWebEnv } from "@osquest/config";
import NextAuth, { type NextAuthResult } from "next-auth";
import { createAuthConfig } from "@/lib/auth-config";
import { getDb } from "@/lib/db";

declare global {
  var __osquestAuth: NextAuthResult | undefined;
}

/**
 * Lazily initializes Auth.js so importing route modules during build/test does
 * not validate web env or open a database connection until a request needs it.
 */
export function getAuth(): NextAuthResult {
  if (globalThis.__osquestAuth === undefined) {
    const env = loadWebEnv();
    const db = getDb();
    globalThis.__osquestAuth = NextAuth(createAuthConfig({ env, db }));
  }
  return globalThis.__osquestAuth;
}
