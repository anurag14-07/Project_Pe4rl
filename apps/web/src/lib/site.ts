import { loadWebEnv } from "@osquest/config";

export const SITE_NAME = "OSQuest";
export const SITE_TAGLINE =
  "Find a welcoming open-source repo, solve a real issue, and earn points for merged work.";

export function pageTitle(page: string): string {
  return `${page} · ${SITE_NAME}`;
}

export function siteUrl(): string {
  return loadWebEnv().SITE_URL;
}

export function canonicalUrl(path: string): string {
  return `${siteUrl().replace(/\/+$/, "")}${path.startsWith("/") ? path : `/${path}`}`;
}
