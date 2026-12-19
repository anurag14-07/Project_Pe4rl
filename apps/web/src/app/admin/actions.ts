"use server";

import { getAuth } from "@/auth";

/** Starts the GitHub OAuth flow and returns the admin to `/admin`. */
export async function signInWithGitHub(): Promise<void> {
  await getAuth().signIn("github", { redirectTo: "/admin" });
}

/** Deletes the database session (if any) and returns to the public home page. */
export async function signOutOfOsQuest(): Promise<void> {
  await getAuth().signOut({ redirectTo: "/" });
}
