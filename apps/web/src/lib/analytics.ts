import { createHmac } from "node:crypto";
import { ANALYTICS_RANGES, type AnalyticsRange } from "@osquest/db";
import { z } from "zod";

/**
 * First-party analytics helpers. Visitor identity is a keyed HMAC of the
 * request IP + user agent; raw IPs, user agents, cookies, and persistent
 * identifiers are never stored.
 */

function containsUnsafePathCharacters(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    const char = value[index];
    if (code <= 0x20 || char === "?" || char === "#") return true;
  }
  return false;
}

const analyticsPathSchema = z
  .string()
  .trim()
  .min(1)
  .max(512)
  .refine((value) => value.startsWith("/") && !value.startsWith("//"), "invalid path")
  .refine((value) => !containsUnsafePathCharacters(value), "invalid path");

const analyticsCollectSchema = z.object({ path: analyticsPathSchema }).strict();

export type ParseAnalyticsCollectResult =
  { readonly ok: true; readonly path: string } | { readonly ok: false };

export function parseAnalyticsCollectBody(input: unknown): ParseAnalyticsCollectResult {
  const parsed = analyticsCollectSchema.safeParse(input);
  if (!parsed.success) return { ok: false };
  return { ok: true, path: parsed.data.path };
}

export function parseAnalyticsRange(value: string | null | undefined): AnalyticsRange {
  if (
    value !== null &&
    value !== undefined &&
    (ANALYTICS_RANGES as readonly string[]).includes(value)
  ) {
    return value as AnalyticsRange;
  }
  return "daily";
}

export function shouldTrackAnalyticsPath(pathname: string): boolean {
  if (!pathname.startsWith("/") || pathname.startsWith("//")) return false;
  if (pathname === "/admin" || pathname.startsWith("/admin/")) return false;
  if (pathname === "/api" || pathname.startsWith("/api/")) return false;
  return !containsUnsafePathCharacters(pathname);
}

export interface VisitorHashInput {
  readonly ip: string;
  readonly userAgent: string;
  readonly secret: string;
}

/** Deterministic privacy-safe visitor key (64 lowercase hex chars). */
export function createVisitorHash(input: VisitorHashInput): string {
  const ip = input.ip.trim().slice(0, 128) || "unknown";
  const userAgent = input.userAgent.trim().slice(0, 512);
  return createHmac("sha256", input.secret)
    .update(`mugen-analytics-v1|${ip}|${userAgent}`, "utf8")
    .digest("hex");
}
