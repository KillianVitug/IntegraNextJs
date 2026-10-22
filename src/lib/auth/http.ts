import { NextResponse } from "next/server";
import type { AuthPermission } from "@/lib/auth/permissions";
import {
  getCurrentAuthContext,
  hasPermission,
  type AuthContext,
} from "@/lib/auth/server";

export const PRIVATE_API_HEADERS = {
  "Cache-Control": "private, no-store, max-age=0",
  Vary: "Cookie",
} as const;

type ApiAuthorization =
  | { auth: AuthContext; error?: never }
  | { auth?: never; error: NextResponse };

export async function authorizeApi(
  permissions: readonly AuthPermission[] = [],
): Promise<ApiAuthorization> {
  const auth = await getCurrentAuthContext();
  if (!auth) {
    return {
      error: NextResponse.json(
        { error: "Unauthorized." },
        { status: 401, headers: PRIVATE_API_HEADERS },
      ),
    };
  }

  if (
    permissions.length > 0 &&
    !permissions.some((permission) => hasPermission(auth, permission))
  ) {
    return {
      error: NextResponse.json(
        { error: "Forbidden." },
        { status: 403, headers: PRIVATE_API_HEADERS },
      ),
    };
  }

  return { auth };
}

export function privateJson(
  body: unknown,
  init: { status?: number; headers?: HeadersInit } = {},
) {
  return NextResponse.json(body, {
    ...init,
    headers: {
      ...PRIVATE_API_HEADERS,
      ...init.headers,
    },
  });
}
