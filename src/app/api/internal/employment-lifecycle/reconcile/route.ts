import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { reconcileEmploymentStatusEvents } from "@/lib/employmentLifecycle";

export const runtime = "nodejs";

function authorized(request: Request) {
  const expected = process.env.EMPLOYMENT_RECONCILE_SECRET?.trim();
  const supplied = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "");
  if (!expected || !supplied) return false;
  const left = Buffer.from(expected);
  const right = Buffer.from(supplied);
  return left.length === right.length && timingSafeEqual(left, right);
}

export async function POST(request: Request) {
  if (!authorized(request)) {
    return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  }
  const result = await reconcileEmploymentStatusEvents({ limit: 200 });
  return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
}
