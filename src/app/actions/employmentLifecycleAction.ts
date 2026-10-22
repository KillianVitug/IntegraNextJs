"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { employmentStatusEnum } from "@/db/schema";
import { AUTH_PERMISSIONS } from "@/lib/auth/permissions";
import { requirePermission } from "@/lib/auth/server";
import {
  cancelEmploymentStatusTransition,
  scheduleEmploymentStatusTransition,
} from "@/lib/employmentLifecycle";
import { requirePhase1Success } from "@/lib/phase1/mutationResult";

const scheduleSchema = z.object({
  employeeId: z.string().uuid(),
  nextStatus: z.enum(employmentStatusEnum.enumValues),
  effectiveDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  reason: z.string().trim().min(3).max(2000),
});

export async function scheduleEmploymentStatusAction(formData: FormData) {
  const actor = await requirePermission(AUTH_PERMISSIONS.EMPLOYEE_LIFECYCLE_MANAGE);
  const values = scheduleSchema.parse(Object.fromEntries(formData.entries()));
  requirePhase1Success(
    await scheduleEmploymentStatusTransition({
      ...values,
      actorAccountId: actor.accountId,
    }),
  );
  revalidatePath("/employeeMaster");
  revalidatePath("/employeeReadiness");
  revalidatePath(`/employeeMaster/form?employeeId=${values.employeeId}`);
}

export async function cancelEmploymentStatusAction(formData: FormData) {
  const actor = await requirePermission(AUTH_PERMISSIONS.EMPLOYEE_LIFECYCLE_MANAGE);
  const eventId = z.string().uuid().parse(formData.get("eventId"));
  const cancellationReason = z
    .string()
    .trim()
    .min(3)
    .max(1000)
    .parse(formData.get("cancellationReason"));
  requirePhase1Success(
    await cancelEmploymentStatusTransition({
      eventId,
      cancellationReason,
      actorAccountId: actor.accountId,
    }),
  );
  revalidatePath("/employeeMaster");
  revalidatePath("/employeeReadiness");
}
