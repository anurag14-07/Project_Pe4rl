"use server";

import { getProfileSettings, updateProfileSettings } from "@osquest/db";
import { redirect } from "next/navigation";
import { getClaimActor } from "@/lib/claim-auth";
import { getDb } from "@/lib/db";
import { parseProfileSettingsForm } from "@/lib/gamification";

const SETTINGS_PATH = "/settings/profile";

function errorRedirect(code: string): string {
  return `${SETTINGS_PATH}?error=${encodeURIComponent(code)}`;
}

/**
 * Server action for the owner profile settings form. Auth is resolved fresh
 * from the database; the database helper validates decoration ownership inside
 * a transaction so an unowned key rolls back every toggle in the form.
 */
export async function updateProfileSettingsAction(formData: FormData): Promise<void> {
  const access = await getClaimActor();
  if (access.kind === "unauthenticated") {
    redirect(`/login?callbackUrl=${encodeURIComponent(SETTINGS_PATH)}`);
  }
  if (access.kind === "banned") {
    redirect(errorRedirect("banned"));
  }

  const parsed = parseProfileSettingsForm(formData);
  if (!parsed.ok) {
    redirect(errorRedirect(parsed.error));
  }

  const db = getDb();
  const result = await updateProfileSettings(db, {
    userId: access.actor.id,
    profilePublic: parsed.data.profilePublic,
    emailNotifications: parsed.data.emailNotifications,
    frameKey: parsed.data.frameKey,
    badgeKeys: [...parsed.data.badgeKeys],
  });

  if (result.kind === "ok") {
    redirect(`${SETTINGS_PATH}?saved=1`);
  }
  if (result.kind === "not_owned") {
    redirect(errorRedirect("not_owned"));
  }
  // Confirm the account still exists so the failure maps to a stable code.
  const existing = await getProfileSettings(db, { userId: access.actor.id });
  redirect(errorRedirect(existing.kind === "not_found" ? "not_found" : "not_owned"));
}
