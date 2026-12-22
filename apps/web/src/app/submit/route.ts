import { NextResponse } from "next/server";

/**
 * `/submit` was replaced by `/my-repo`. Keep old links working with a
 * permanent 301 redirect.
 */
export const dynamic = "force-static";

export function GET(request: Request): Response {
  const target = new URL("/my-repo", request.url);
  return NextResponse.redirect(target, 301);
}
