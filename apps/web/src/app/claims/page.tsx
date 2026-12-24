import { permanentRedirect } from "next/navigation";
import { z } from "zod";
import type { SearchParamsInput } from "@/lib/filters";

const STATUS_VALUES = ["active", "merged", "abandoned", "expired", "rejected"] as const;

const claimsRedirectParamsSchema = z.object({
  status: z.enum(STATUS_VALUES).optional().catch(undefined),
  cursor: z.string().trim().min(1).max(4096).optional().catch(undefined),
  claim_error: z.string().trim().max(64).optional().catch(undefined),
});

function firstValue(input: SearchParamsInput, key: string): string | undefined {
  const value = input[key];
  return Array.isArray(value) ? value[0] : value;
}

/**
 * The claims tracker now lives at `/dashboard`. Keep old `/claims` links
 * working with a permanent redirect that preserves validated status/cursor/
 * error params and drops unknown ones.
 */
export default async function ClaimsRedirectPage({
  searchParams,
}: Readonly<{ searchParams: Promise<SearchParamsInput> }>) {
  const input = await searchParams;
  const record: Record<string, string> = {};
  for (const key of Object.keys(input)) {
    const value = firstValue(input, key);
    if (value !== undefined) record[key] = value;
  }
  const parsed = claimsRedirectParamsSchema.parse(record);
  const query = new URLSearchParams();
  if (parsed.status !== undefined) query.set("status", parsed.status);
  if (parsed.cursor !== undefined) query.set("cursor", parsed.cursor);
  if (parsed.claim_error !== undefined) query.set("claim_error", parsed.claim_error);
  const queryString = query.toString();
  permanentRedirect(queryString.length > 0 ? `/dashboard?${queryString}` : "/dashboard");
}
