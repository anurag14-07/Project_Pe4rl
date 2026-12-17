import { z } from "zod";

/**
 * Claim start (Part 07). Until then every well-formed request returns 501.
 * The "Work on this" button already links here with loading/disabled states.
 */
export const dynamic = "force-dynamic";

const querySchema = z.object({ issue: z.string().uuid() });

export function GET(request: Request): Response {
  const issueId = new URL(request.url).searchParams.get("issue") ?? "";
  const parsed = querySchema.safeParse({ issue: issueId });
  if (!parsed.success) {
    return Response.json(
      { error: "invalid_issue", message: "A valid issue id is required." },
      { status: 400, headers: { "cache-control": "no-store" } },
    );
  }
  return Response.json(
    { error: "not_implemented", message: "Claims launch soon. Browse freely in the meantime." },
    { status: 501, headers: { "cache-control": "no-store" } },
  );
}
