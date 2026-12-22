import Link from "next/link";
import { getViewerSafe } from "@/lib/viewer";
import { SiteHeader } from "./SiteHeader";

/**
 * Viewer-dependent chrome split out of the root layout so public pages can
 * stream their skeleton immediately instead of waiting on Auth.js/Postgres.
 * Fail closed: a viewer lookup error renders the signed-out state.
 */
export async function ViewerSiteHeader() {
  const viewer = await getViewerSafe().catch(() => null);
  return <SiteHeader viewer={viewer} />;
}

/** Admin-panel footer shortcut, only shown for a fresh verified admin. */
export async function ViewerFooterAdminLink() {
  const viewer = await getViewerSafe().catch(() => null);
  if (viewer?.isAdmin !== true) return null;
  return <Link href="/admin">Admin panel</Link>;
}
