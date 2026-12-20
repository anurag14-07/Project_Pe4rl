"use server";

import { deleteAccount } from "@osquest/db";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getAuth } from "@/auth";
import { parseAccountDeleteConfirmation } from "@/lib/account";
import { getClaimActor } from "@/lib/claim-auth";
import { getDb } from "@/lib/db";
import { checkAccountRateLimit, clientIpFromHeaders } from "@/lib/rate-limit";

const ACCOUNT_PATH = "/settings/account";

function errorRedirect(code: string): string {
  return `${ACCOUNT_PATH}?error=${encodeURIComponent(code)}`;
}

/**
 * Server action for the owner account deletion form. Requires the literal
 * DELETE confirmation, rate-limits per IP and user in Postgres, anonymizes the
 * account in one transaction, then clears the browser session cookie.
 */
export async function deleteAccountAction(formData: FormData): Promise<void> {
  const access = await getClaimActor();
  if (access.kind === "unauthenticated") {
    redirect(`/login?callbackUrl=${encodeURIComponent(ACCOUNT_PATH)}`);
  }
  if (access.kind === "banned") {
    redirect(errorRedirect("banned"));
  }
  if (!parseAccountDeleteConfirmation(formData.get("confirm"))) {
    redirect(errorRedirect("confirm"));
  }

  const headerList = await headers();
  const db = getDb();
  const limit = await checkAccountRateLimit(db, {
    action: "delete",
    userId: access.actor.id,
    ip: clientIpFromHeaders(headerList),
  });
  if (!limit.allowed) {
    redirect(errorRedirect("rate_limited"));
  }

  let result: Awaited<ReturnType<typeof deleteAccount>>;
  try {
    result = await deleteAccount(db, { userId: access.actor.id, now: new Date() });
  } catch (error) {
    const name = error instanceof Error ? error.name : "UnknownError";
    console.error(`[settings/account] delete_failed ${name}`);
    redirect(errorRedirect("internal_error"));
  }
  if (result.kind === "not_found") {
    redirect(errorRedirect("not_found"));
  }

  try {
    await getAuth().signOut({ redirect: false });
  } catch (error) {
    const name = error instanceof Error ? error.name : "UnknownError";
    console.error(`[settings/account] signout_failed ${name}`);
  }
  redirect("/?account=deleted");
}
