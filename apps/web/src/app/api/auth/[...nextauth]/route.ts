import type { NextRequest } from "next/server";
import { getAuth } from "@/auth";

export const dynamic = "force-dynamic";

export function GET(request: NextRequest): Promise<Response> {
  return getAuth().handlers.GET(request);
}

export function POST(request: NextRequest): Promise<Response> {
  return getAuth().handlers.POST(request);
}
