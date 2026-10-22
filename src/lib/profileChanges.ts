import { and, eq, isNull, ne, sql } from "drizzle-orm";
import { db, type DbClient } from "@/db";
import {
  authAccounts,
  employeeProfileChangeRequests,
  employees,
  employeesOtherReferences,
  type EmployeeProfilePersonalChanges,
} from "@/db/schema";
import { recordAdminAuditEvent } from "@/lib/admin";
import { syncLinkedAccountEmailTx } from "@/lib/auth/server";
import {
  phase1Failure,
  phase1Success,
  type Phase1MutationResult,
} from "@/lib/phase1/mutationResult";

export type PersonalProfileValues = Required<EmployeeProfilePersonalChanges>;

export type ProfileChangeDependencies = {
  database?: typeof db;
  clock?: () => Date;
};

const employeeFields = ["firstName", "middleName", "lastName", "suffix"] as const;
const referenceFields = [
  "address",
  "email",
  "telephoneNo",
  "birthday",
  "civilStatus",
  "gender",
] as const;
const allowedFields = new Set<string>([...employeeFields, ...referenceFields]);

function normalize(value: unknown) {
  return value == null || value === "" ? null : String(value).trim();
}

function isUniqueViolation(error: unknown) {
  return Boolean(
    error &&
      typeof error === "object" &&
      "code" in error &&
      (error as { code?: string }).code === "23505",
  );
}

export async function loadPersonalProfileRecord(
  employeeId: string,
  database: DbClient = db,
) {
  const [row] = await database
    .select({
      employeeId: employees.id,
      firstName: employees.firstName,
      middleName: employees.middleName,
      lastName: employees.lastName,
      suffix: employees.suffix,
      employeeUpdatedAt: employees.updatedAt,
      address: employeesOtherReferences.address,
      email: employeesOtherReferences.email,
      telephoneNo: employeesOtherReferences.telephoneNo,
      birthday: employeesOtherReferences.birthday,
      civilStatus: employeesOtherReferences.civilStatus,
      gender: employeesOtherReferences.gender,
      referencesUpdatedAt: employeesOtherReferences.updatedAt,
    })
    .from(employees)
    .leftJoin(
      employeesOtherReferences,
      and(
        eq(employees.id, employeesOtherReferences.employeeId),
        isNull(employeesOtherReferences.deletedAt),
      ),
    )
    .where(and(eq(employees.id, employeeId), isNull(employees.deletedAt)))
    .limit(1);

  return row ?? null;
}

export function personalProfileValues(
  row: NonNullable<Awaited<ReturnType<typeof loadPersonalProfileRecord>>>,
): PersonalProfileValues {
  return {
    firstName: row.firstName,
    middleName: row.middleName,
    lastName: row.lastName,
    suffix: row.suffix,
    address: row.address,
    email: row.email,
    telephoneNo: row.telephoneNo,
    birthday: row.birthday,
    civilStatus: row.civilStatus,
    gender: row.gender,
  };
}

export async function submitProfileChangeRequest(
  args: {
    employeeId: string;
    requesterAccountId: string;
    proposedValues: PersonalProfileValues;
    requestReason?: string | null;
  },
  dependencies: ProfileChangeDependencies = {},
): Promise<Phase1MutationResult<{ requestId: string }>> {
  const database = dependencies.database ?? db;
  const now = dependencies.clock?.() ?? new Date();

  try {
    return await database.transaction(async (tx) => {
      await tx.execute(sql`
        select ${employees.id}
        from ${employees}
        where ${employees.id} = ${args.employeeId}
        for update
      `);
      const current = await loadPersonalProfileRecord(args.employeeId, tx);
      if (!current) return phase1Failure("not-found", "Employee profile not found.");

      const currentValues = personalProfileValues(current);
      const proposedValues = {
        ...args.proposedValues,
        email: args.proposedValues.email?.toLowerCase() ?? null,
      };
      const keys = Object.keys(proposedValues);
      if (keys.some((key) => !allowedFields.has(key))) {
        return phase1Failure("validation", "The request contains a field HR must manage directly.");
      }
      const changedKeys = (keys as Array<keyof PersonalProfileValues>).filter(
        (key) => normalize(proposedValues[key]) !== normalize(currentValues[key]),
      );
      if (changedKeys.length === 0) {
        return phase1Failure("validation", "No profile changes were entered.");
      }

      const pending = await tx.query.employeeProfileChangeRequests.findFirst({
        where: and(
          eq(employeeProfileChangeRequests.employeeId, args.employeeId),
          eq(employeeProfileChangeRequests.status, "Pending"),
        ),
      });
      if (pending) {
        return phase1Failure("conflict", "You already have a pending profile request.");
      }

      const originalValues = Object.fromEntries(
        changedKeys.map((key) => [key, currentValues[key]]),
      ) as EmployeeProfilePersonalChanges;
      const changedValues = Object.fromEntries(
        changedKeys.map((key) => [key, proposedValues[key]]),
      ) as EmployeeProfilePersonalChanges;
      const [request] = await tx
        .insert(employeeProfileChangeRequests)
        .values({
          employeeId: args.employeeId,
          requestedByAccountId: args.requesterAccountId,
          originalValues,
          proposedValues: changedValues,
          requestReason: args.requestReason || null,
          sourceEmployeeUpdatedAt: current.employeeUpdatedAt,
          sourceReferencesUpdatedAt: current.referencesUpdatedAt,
          createdAt: now,
          updatedAt: now,
        })
        .returning({ id: employeeProfileChangeRequests.id });

      await recordAdminAuditEvent({
        actorUserId: args.requesterAccountId,
        entityType: "employee_profile_change_request",
        entityId: request.id,
        subjectEmployeeId: args.employeeId,
        action: "employee.profile_change_requested",
        beforeSnapshot: originalValues,
        afterSnapshot: changedValues,
        database: tx,
      });
      return phase1Success({ requestId: request.id });
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      return phase1Failure("conflict", "You already have a pending profile request.");
    }
    throw error;
  }
}

export async function cancelProfileChangeRequest(
  args: { requestId: string; employeeId: string; actorAccountId: string },
  dependencies: ProfileChangeDependencies = {},
): Promise<Phase1MutationResult<{ requestId: string }>> {
  const database = dependencies.database ?? db;
  const now = dependencies.clock?.() ?? new Date();
  return database.transaction(async (tx) => {
    await tx.execute(sql`
      select ${employeeProfileChangeRequests.id}
      from ${employeeProfileChangeRequests}
      where ${employeeProfileChangeRequests.id} = ${args.requestId}
      for update
    `);
    const request = await tx.query.employeeProfileChangeRequests.findFirst({
      where: and(
        eq(employeeProfileChangeRequests.id, args.requestId),
        eq(employeeProfileChangeRequests.employeeId, args.employeeId),
        eq(employeeProfileChangeRequests.status, "Pending"),
      ),
    });
    if (!request) return phase1Failure("not-found", "Pending request not found.");

    await tx
      .update(employeeProfileChangeRequests)
      .set({ status: "Cancelled", updatedAt: now })
      .where(eq(employeeProfileChangeRequests.id, args.requestId));
    await recordAdminAuditEvent({
      actorUserId: args.actorAccountId,
      entityType: "employee_profile_change_request",
      entityId: args.requestId,
      subjectEmployeeId: args.employeeId,
      action: "employee.profile_change_cancelled",
      database: tx,
    });
    return phase1Success({ requestId: args.requestId });
  });
}

export async function reviewProfileChangeRequest(
  args: {
    requestId: string;
    decision: "Approved" | "Denied";
    reviewerNote?: string | null;
    actorAccountId: string;
  },
  dependencies: ProfileChangeDependencies = {},
): Promise<Phase1MutationResult<{ requestId: string; employeeId: string }>> {
  if (args.decision === "Denied" && !args.reviewerNote?.trim()) {
    return phase1Failure("validation", "A denial reason is required.");
  }
  const database = dependencies.database ?? db;
  const now = dependencies.clock?.() ?? new Date();

  try {
    return await database.transaction(async (tx) => {
      await tx.execute(sql`
        select ${employeeProfileChangeRequests.id}
        from ${employeeProfileChangeRequests}
        where ${employeeProfileChangeRequests.id} = ${args.requestId}
        for update
      `);
      const request = await tx.query.employeeProfileChangeRequests.findFirst({
        where: and(
          eq(employeeProfileChangeRequests.id, args.requestId),
          eq(employeeProfileChangeRequests.status, "Pending"),
        ),
      });
      if (!request) return phase1Failure("not-found", "Pending request not found.");

      if (args.decision === "Denied") {
        await tx
          .update(employeeProfileChangeRequests)
          .set({
            status: "Denied",
            reviewedByAccountId: args.actorAccountId,
            reviewerNote: args.reviewerNote!.trim(),
            reviewedAt: now,
            updatedAt: now,
          })
          .where(eq(employeeProfileChangeRequests.id, request.id));
      } else {
        await tx.execute(sql`
          select ${employees.id}
          from ${employees}
          where ${employees.id} = ${request.employeeId}
          for update
        `);
        await tx.execute(sql`
          select ${employeesOtherReferences.id}
          from ${employeesOtherReferences}
          where ${employeesOtherReferences.employeeId} = ${request.employeeId}
          for update
        `);
        const current = await loadPersonalProfileRecord(request.employeeId, tx);
        if (!current) return phase1Failure("not-found", "Employee profile not found.");
        const currentValues = personalProfileValues(current);
        for (const [key, original] of Object.entries(request.originalValues)) {
          if (normalize(currentValues[key as keyof PersonalProfileValues]) !== normalize(original)) {
            return phase1Failure(
              "conflict",
              `The ${key} field changed after this request was submitted. Deny it and ask the employee to resubmit.`,
            );
          }
        }

        const proposed = request.proposedValues;
        if ("email" in proposed && proposed.email) {
          const normalizedEmail = proposed.email.toLowerCase();
          const [existingReference] = await tx
            .select({ employeeId: employeesOtherReferences.employeeId })
            .from(employeesOtherReferences)
            .where(
              and(
                sql`lower(${employeesOtherReferences.email}) = ${normalizedEmail}`,
                ne(employeesOtherReferences.employeeId, request.employeeId),
                isNull(employeesOtherReferences.deletedAt),
              ),
            )
            .limit(1);
          const [existingAccount] = await tx
            .select({ employeeId: authAccounts.employeeId })
            .from(authAccounts)
            .where(
              and(
                sql`lower(${authAccounts.email}) = ${normalizedEmail}`,
                ne(authAccounts.employeeId, request.employeeId),
              ),
            )
            .limit(1);
          if (existingReference || existingAccount) {
            return phase1Failure(
              "conflict",
              "That email address is already assigned to another employee or account.",
            );
          }
        }

        const employeeUpdates = Object.fromEntries(
          employeeFields
            .filter((key) => key in proposed)
            .map((key) => [key, proposed[key]]),
        );
        const referenceUpdates = Object.fromEntries(
          referenceFields
            .filter((key) => key in proposed)
            .map((key) => [key, proposed[key]]),
        );
        if (Object.keys(employeeUpdates).length > 0) {
          await tx
            .update(employees)
            .set({ ...employeeUpdates, updatedAt: now })
            .where(eq(employees.id, request.employeeId));
        }
        if (Object.keys(referenceUpdates).length > 0) {
          await tx
            .insert(employeesOtherReferences)
            .values({ employeeId: request.employeeId, ...referenceUpdates })
            .onConflictDoUpdate({
              target: employeesOtherReferences.employeeId,
              set: { ...referenceUpdates, updatedAt: now },
            });
        }
        if ("email" in proposed) {
          const accountEmailChange = await syncLinkedAccountEmailTx(
            tx,
            request.employeeId,
            proposed.email ?? null,
            now,
          );
          if (accountEmailChange?.changed) {
            await recordAdminAuditEvent({
              actorUserId: args.actorAccountId,
              entityType: "auth_account",
              entityId: accountEmailChange.accountId,
              subjectEmployeeId: request.employeeId,
              action: "account.sessions_revoked",
              beforeSnapshot: { email: accountEmailChange.previousEmail },
              afterSnapshot: { email: accountEmailChange.nextEmail },
              metadata: { reason: "profile_email_changed" },
              database: tx,
            });
          }
        }
        await tx
          .update(employeeProfileChangeRequests)
          .set({
            status: "Approved",
            reviewedByAccountId: args.actorAccountId,
            reviewerNote: args.reviewerNote?.trim() || null,
            reviewedAt: now,
            appliedAt: now,
            updatedAt: now,
          })
          .where(eq(employeeProfileChangeRequests.id, request.id));
      }

      await recordAdminAuditEvent({
        actorUserId: args.actorAccountId,
        entityType: "employee_profile_change_request",
        entityId: request.id,
        subjectEmployeeId: request.employeeId,
        action:
          args.decision === "Approved"
            ? "employee.profile_change_approved"
            : "employee.profile_change_denied",
        beforeSnapshot: request.originalValues,
        afterSnapshot:
          args.decision === "Approved" ? request.proposedValues : undefined,
        metadata: { reviewerNote: args.reviewerNote?.trim() || null },
        database: tx,
      });
      return phase1Success({ requestId: request.id, employeeId: request.employeeId });
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      return phase1Failure(
        "conflict",
        "That email address is already assigned to another employee or account.",
      );
    }
    throw error;
  }
}
