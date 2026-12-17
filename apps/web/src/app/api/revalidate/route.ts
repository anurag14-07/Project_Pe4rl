import { createHash, timingSafeEqual } from "node:crypto";
import { loadWebEnv } from "@osquest/config";
import { getRepoFullNameById } from "@osquest/db";
import { revalidateTag } from "next/cache";
import { z } from "zod";
import { getDb } from "@/lib/db";

/**
 * Contract (docs/DECISIONS.md, worker): POST /api/revalidate with
 * Authorization: Bearer REVALIDATE_SECRET and JSON {tags}.
 * Tags: "home", "issues", "repo-page", "repo:{id}" (repo UUID or owner/name,
 * both are revalidated when a UUID maps to a repo).
 */
export const dynamic = "force-dynamic";

const MAX_REQUESTS_PER_MINUTE = 30;
const WINDOW_MS = 60_000;
const hitsByIp = new Map<string, number[]>();

function clientIp(request: Request): string {
  const forwarded = request.headers.get("x-forwarded-for");
  return forwarded?.split(",")[0]?.trim() || "unknown";
}

function rateLimited(request: Request): boolean {
  const ip = clientIp(request);
  const now = Date.now();
  const hits = (hitsByIp.get(ip) ?? []).filter((ts) => now - ts < WINDOW_MS);
  hits.push(now);
  hitsByIp.set(ip, hits);
  return hits.length > MAX_REQUESTS_PER_MINUTE;
}

function secretsEqual(provided: string, expected: string): boolean {
  const a = createHash("sha256").update(provided).digest();
  const b = createHash("sha256").update(expected).digest();
  return timingSafeEqual(a, b);
}

const bodySchema = z.object({
  tags: z
    .array(
      z
        .string()
        .trim()
        .min(1)
        .max(160)
        .regex(/^(home|issues|repo-page|repo:[A-Za-z0-9][A-Za-z0-9\-./]*)$/, "unknown tag"),
    )
    .min(1)
    .max(20),
});
const UUID_TAG = /^repo:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

export async function POST(request: Request): Promise<Response> {
  if (rateLimited(request)) {
    return Response.json(
      { error: "rate_limited" },
      { status: 429, headers: { "cache-control": "no-store" } },
    );
  }

  const authorization = request.headers.get("authorization") ?? "";
  const provided = authorization.startsWith("Bearer ") ? authorization.slice("Bearer ".length) : "";
  const expected = loadWebEnv().REVALIDATE_SECRET;
  if (provided.length === 0 || !secretsEqual(provided, expected)) {
    return Response.json(
      { error: "unauthorized" },
      { status: 401, headers: { "cache-control": "no-store" } },
    );
  }

  let body: unknown;
  try {
    body = (await request.json()) as unknown;
  } catch {
    return Response.json(
      { error: "invalid_json" },
      { status: 400, headers: { "cache-control": "no-store" } },
    );
  }
  const parsed = bodySchema.safeParse(body);
  if (!parsed.success) {
    return Response.json(
      { error: "invalid_body" },
      { status: 400, headers: { "cache-control": "no-store" } },
    );
  }

  const revalidated: string[] = [];
  for (const tag of parsed.data.tags) {
    // Route-handler revalidation: expire immediately (Next 16 two-arg form).
    revalidateTag(tag, { expire: 0 });
    revalidated.push(tag);
    const uuidMatch = UUID_TAG.exec(tag);
    if (uuidMatch !== null && uuidMatch[1] !== undefined) {
      const fullName = await getRepoFullNameById(getDb(), uuidMatch[1]).catch(() => null);
      if (fullName !== null) {
        const nameTag = `repo:${fullName.toLowerCase()}`;
        revalidateTag(nameTag, { expire: 0 });
        revalidated.push(nameTag);
      }
    }
  }

  return Response.json({ revalidated }, { status: 200, headers: { "cache-control": "no-store" } });
}
