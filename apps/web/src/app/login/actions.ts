"use server";

import { getAuth } from "@/auth";
import { safeCallbackUrl } from "@/lib/callback-url";

/**
 * Starts the GitHub OAuth flow. `callbackUrl` comes from a hidden form field
 * and is validated as a same-origin relative path before being stored by
 * Auth.js; unsafe values fall back to `/dashboard`.
 */
export async function signInWithGitHub(formData: FormData): Promise<void> {
  const raw = formData.get("callbackUrl");
  const callbackUrl = safeCallbackUrl(typeof raw === "string" ? raw : undefined, "/dashboard");
  await getAuth().signIn("github", { redirectTo: callbackUrl });
}

/** Deletes the database session (if any) and returns to the public home page. */
export async function signOutOfOsQuest(): Promise<void> {
  await getAuth().signOut({ redirectTo: "/" });
}
