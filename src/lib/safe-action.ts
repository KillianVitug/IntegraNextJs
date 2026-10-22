import { createSafeActionClient } from "next-safe-action";
import { z } from "zod";
import { ALL_AUTH_PERMISSIONS, type AuthPermission } from "@/lib/auth/permissions";
import { requirePermission } from "@/lib/auth/server";

const baseActionClient = createSafeActionClient({
  defineMetadataSchema() {
    return z.object({
      actionName: z.string(),
      permission: z.string().optional(),
    });
  },
});

export const actionClient = baseActionClient.use(async ({ metadata, next }) => {
  const permission = metadata.permission;
  if (permission) {
    if (!ALL_AUTH_PERMISSIONS.includes(permission as AuthPermission)) {
      throw new Error(`Unknown action permission: ${permission}`);
    }
    await requirePermission(permission as AuthPermission);
  }

  return next();
});
