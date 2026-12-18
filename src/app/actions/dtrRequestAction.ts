"use server";

import { requireAdminActor } from "@/lib/admin";
import { AUTH_PERMISSIONS } from "@/lib/auth/permissions";
import { reviewDtrRequest } from "@/lib/manager/dtrRequests";
import { payrollActionResult } from "@/lib/payroll/validation";

export async function reviewDtrRequestAction(id:string,revision:number) {
  await requireAdminActor(AUTH_PERMISSIONS.ATTENDANCE_MANAGE);
  return payrollActionResult(()=>reviewDtrRequest(id,revision));
}
