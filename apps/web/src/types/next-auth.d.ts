import type { DefaultSession } from "next-auth";

export type OsQuestAuthRole = "user" | "reviewer" | "admin";

declare module "next-auth" {
  interface Session {
    user: {
      id: string;
      githubId: string;
      login: string;
      role: OsQuestAuthRole;
    } & DefaultSession["user"];
  }

  interface User {
    githubId?: string;
    login?: string;
    avatarUrl?: string | null;
    role?: OsQuestAuthRole;
    bannedAt?: Date | null;
  }
}
