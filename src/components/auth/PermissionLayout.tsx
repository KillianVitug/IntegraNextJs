import type { ReactNode } from "react";
import type { AuthPermission } from "@/lib/auth/permissions";
import { requirePermission } from "@/lib/auth/server";

export async function PermissionLayout({
  permission,
  children,
}: {
  permission: AuthPermission;
  children: ReactNode;
}) {
  await requirePermission(permission, { redirectTo: "/" });
  return children;
}
