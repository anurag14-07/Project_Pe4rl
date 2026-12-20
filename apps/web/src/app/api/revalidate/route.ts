import { createHash, timingSafeEqual } from "node:crypto";
import { loadWebEnv } from "@osquest/config";
import { getRepoFullNameById, QueryInputError } from "@osquest/db";
import { revalidateTag } from "next/cache";
import { z } from "zod";
import { getDb } from "@/lib/db";
import { readBoundedJsonBody } from "@/lib/http-boundary";
import { checkRevalidateRateLimit, clientIpFromHeaders } from "@/lib/rate-limit";

/**
 * Contract (docs/DECISIONS.md, worker): POST /api/revalidate with
 * Authorization: Bearer REVALIDATE_SECRET and JSON {tags}.
 * Tags: "home", "issues", "repo-page", "repo:{id}" (repo UUID or owner/name,
 * both are revalidated when a UUID maps to a repo).
 */
export const dynamic = "force-dynamic";

const NO_STORE = { "cache-control": "no-store" } as const;

function json(body: unknown, status: number, extraHeaders: HeadersInit = {}): Response {
  return Response.json(body, { status, headers: { ...NO_STORE, ...extraHeaders } });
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
  try {
    const ip = clientIpFromHeaders(request.headers);
    const limit = await checkRevalidateRateLimit(getDb(), { ip });
    if (!limit.allowed) {
      return json({ error: "rate_limited" }, 429, {
        "retry-after": String(Math.max(1, Math.ceil(limit.retryAfterSeconds))),
      });
    }

    const authorization = request.headers.get("authorization") ?? "";
    const provided = authorization.startsWith("Bearer ")
      ? authorization.slice("Bearer ".length)
      : "";
    const expected = loadWebEnv().REVALIDATE_SECRET;
    if (provided.length === 0 || !secretsEqual(provided, expected)) {
      return json({ error: "unauthorized" }, 401);
    }

    const body = await readBoundedJsonBody(request);
    if (!body.ok) {
      if (body.error === "payload_too_large") return json({ error: body.error }, body.status);
      return json({ error: "invalid_json" }, body.status);
    }
    const parsed = bodySchema.safeParse(body.value);
    if (!parsed.success) {
      return json({ error: "invalid_body" }, 400);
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

    return json({ revalidated }, 200);
  } catch (error) {
    if (error instanceof QueryInputError) {
      return json({ error: "invalid_request" }, 400);
    }
    const name = error instanceof Error ? error.name : "UnknownError";
    console.error(`[api/revalidate] ${name}`);
    return json({ error: "internal_error" }, 500);
  }
}
