"use server";

import { revalidatePath } from "next/cache";
import { and, desc, eq, ilike, or } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import {
  employeeProfileChangeRequests,
  employees,
} from "@/db/schema";
import { AUTH_PERMISSIONS } from "@/lib/auth/permissions";
import { requireEmployee, requirePermission } from "@/lib/auth/server";
import { requirePhase1Success } from "@/lib/phase1/mutationResult";
import {
  cancelProfileChangeRequest,
  loadPersonalProfileRecord,
  reviewProfileChangeRequest,
  submitProfileChangeRequest,
  type PersonalProfileValues,
} from "@/lib/profileChanges";

const nullableText = z.preprocess(
  (value) => (typeof value === "string" && value.trim() === "" ? null : value),
  z.string().trim().max(255).nullable(),
);

const profileChangeSchema = z.object({
  firstName: z.string().trim().min(1).max(50),
  middleName: nullableText,
  lastName: z.string().trim().min(1).max(50),
  suffix: nullableText,
  address: nullableText,
  email: z.preprocess(
    (value) => (typeof value === "string" && value.trim() === "" ? null : value),
    z.string().trim().email().max(255).nullable(),
  ),
  telephoneNo: nullableText,
  birthday: z.preprocess(
    (value) => (typeof value === "string" && value.trim() === "" ? null : value),
    z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),
  ),
  civilStatus: z.preprocess(
    (value) => (value === "" ? null : value),
    z.enum(["Single", "Married"]).nullable(),
  ),
  gender: z.preprocess(
    (value) => (value === "" ? null : value),
    z.enum(["Male", "Female"]).nullable(),
  ),
  requestReason: z.string().trim().max(1000).optional(),
});

const reviewSchema = z.object({
  requestId: z.string().uuid(),
  decision: z.enum(["Approved", "Denied"]),
  reviewerNote: z.string().trim().max(1000).optional(),
});

function formValues(formData: FormData) {
  return Object.fromEntries(formData.entries());
}

export async function loadPersonalProfile(employeeId: string) {
  const auth = await requireEmployee();
  if (auth.employeeId !== employeeId) throw new Error("Profile not found.");
  return loadPersonalProfileRecord(employeeId);
}

export async function submitProfileChangeRequestAction(formData: FormData) {
  const auth = await requireEmployee();
  const values = profileChangeSchema.parse(formValues(formData));
  const proposedValues: PersonalProfileValues = {
    firstName: values.firstName,
    middleName: values.middleName,
    lastName: values.lastName,
    suffix: values.suffix,
    address: values.address,
    email: values.email?.toLowerCase() ?? null,
    telephoneNo: values.telephoneNo,
    birthday: values.birthday,
    civilStatus: values.civilStatus,
    gender: values.gender,
  };
  requirePhase1Success(
    await submitProfileChangeRequest({
      employeeId: auth.employeeId,
      requesterAccountId: auth.accountId,
      proposedValues,
      requestReason: values.requestReason,
    }),
  );
  revalidatePath("/employeeProfile/requests");
  revalidatePath("/employeeMaster/profile-change-requests");
}

export async function cancelProfileChangeRequestAction(formData: FormData) {
  const auth = await requireEmployee();
  const requestId = z.string().uuid().parse(formData.get("requestId"));
  requirePhase1Success(
    await cancelProfileChangeRequest({
      requestId,
      employeeId: auth.employeeId,
      actorAccountId: auth.accountId,
    }),
  );
  revalidatePath("/employeeProfile/requests");
}

export async function reviewProfileChangeRequestAction(formData: FormData) {
  const actor = await requirePermission(
    AUTH_PERMISSIONS.EMPLOYEE_PROFILE_CHANGES_REVIEW,
  );
  const values = reviewSchema.parse(formValues(formData));
  requirePhase1Success(
    await reviewProfileChangeRequest({
      ...values,
      actorAccountId: actor.accountId,
    }),
  );
  revalidatePath("/employeeMaster/profile-change-requests");
  revalidatePath("/employeeProfile");
  revalidatePath("/employeeReadiness");
}

export async function listMyProfileChangeRequests(employeeId: string) {
  const auth = await requireEmployee();
  if (auth.employeeId !== employeeId) throw new Error("Profile requests not found.");

  return db
    .select()
    .from(employeeProfileChangeRequests)
    .where(eq(employeeProfileChangeRequests.employeeId, employeeId))
    .orderBy(desc(employeeProfileChangeRequests.createdAt))
    .limit(50);
}

export async function listProfileChangeRequestsForReview(args: {
  search?: string;
  status?: "Pending" | "Approved" | "Denied" | "Cancelled";
}) {
  await requirePermission(AUTH_PERMISSIONS.EMPLOYEE_PROFILE_CHANGES_REVIEW);
  const conditions = [
    eq(employeeProfileChangeRequests.status, args.status ?? "Pending"),
  ];
  if (args.search?.trim()) {
    const pattern = `%${args.search.trim()}%`;
    conditions.push(
      or(
        ilike(employees.employeeNo, pattern),
        ilike(employees.firstName, pattern),
        ilike(employees.lastName, pattern),
      )!,
    );
  }

  return db
    .select({
      request: employeeProfileChangeRequests,
      employeeNo: employees.employeeNo,
      firstName: employees.firstName,
      lastName: employees.lastName,
    })
    .from(employeeProfileChangeRequests)
    .innerJoin(employees, eq(employeeProfileChangeRequests.employeeId, employees.id))
    .where(and(...conditions))
    .orderBy(desc(employeeProfileChangeRequests.createdAt))
    .limit(100);
}
