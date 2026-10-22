import { db } from "@/db";
import {
  authAccounts,
  employeeEmploymentStatusEvents,
  employees,
  employeesGeneralInfo,
  employmentStatusEnum,
} from "@/db/schema";
import {
  recordAdminAuditEvents,
  type AdminAuditEventInput,
} from "@/lib/admin";
import { revokeAccountArtifactsForAccountIdsTx } from "@/lib/auth/server";
import {
  phase1Failure,
  phase1Success,
  type Phase1MutationResult,
} from "@/lib/phase1/mutationResult";
import { and, asc, eq, inArray, lte, sql } from "drizzle-orm";

export const separatedStatusValues = [
  "Resigned",
  "Terminated",
  "Finished Conctract",
] as const;

export function manilaBusinessDate(now = new Date()) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Manila",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

function isSeparatedStatus(value: string) {
  return separatedStatusValues.some((status) => status === value);
}

type EmploymentLifecycleDependencies = {
  database?: typeof db;
  clock?: () => Date;
};

type EmploymentStatus = (typeof employmentStatusEnum.enumValues)[number];

function isUniqueViolation(error: unknown) {
  return Boolean(
    error &&
      typeof error === "object" &&
      "code" in error &&
      (error as { code?: string }).code === "23505",
  );
}

export async function scheduleEmploymentStatusTransition(
  args: {
    employeeId: string;
    nextStatus: EmploymentStatus;
    effectiveDate: string;
    reason: string;
    actorAccountId: string;
  },
  dependencies: EmploymentLifecycleDependencies = {},
): Promise<Phase1MutationResult<{ eventId: string; applied: boolean }>> {
  const database = dependencies.database ?? db;
  const now = dependencies.clock?.() ?? new Date();
  const separated = isSeparatedStatus(args.nextStatus);
  if (separated && args.reason.trim().length < 3) {
    return phase1Failure("validation", "A separation reason is required.");
  }

  try {
    const result = await database.transaction(async (tx) => {
      await tx.execute(sql`
        select ${employees.id}
        from ${employees}
        where ${employees.id} = ${args.employeeId}
        for update
      `);
      const [employee] = await tx
        .select({
          id: employees.id,
          currentStatus: employeesGeneralInfo.employmentStatus,
        })
        .from(employees)
        .leftJoin(
          employeesGeneralInfo,
          eq(employees.id, employeesGeneralInfo.employeeId),
        )
        .where(eq(employees.id, args.employeeId))
        .limit(1);
      if (!employee) return phase1Failure("not-found", "Employee not found.");
      if (employee.currentStatus === args.nextStatus) {
        return phase1Failure(
          "conflict",
          "The employee already has this employment status.",
        );
      }
      const existing = await tx.query.employeeEmploymentStatusEvents.findFirst({
        where: and(
          eq(employeeEmploymentStatusEvents.employeeId, args.employeeId),
          eq(employeeEmploymentStatusEvents.state, "Scheduled"),
        ),
      });
      if (existing) {
        return phase1Failure(
          "conflict",
          "Cancel the existing scheduled transition first.",
        );
      }

      const [created] = await tx
        .insert(employeeEmploymentStatusEvents)
        .values({
          employeeId: args.employeeId,
          previousStatus: employee.currentStatus,
          nextStatus: args.nextStatus,
          effectiveDate: args.effectiveDate,
          reason: args.reason.trim(),
          requiresFinalPay: separated,
          initiatedByAccountId: args.actorAccountId,
          createdAt: now,
          updatedAt: now,
        })
        .returning({ id: employeeEmploymentStatusEvents.id });
      await recordAdminAuditEvents(
        [
          {
            actorUserId: args.actorAccountId,
            entityType: "employee_employment_status_event",
            entityId: created.id,
            subjectEmployeeId: args.employeeId,
            action: separated
              ? "employee.offboarding_scheduled"
              : "employee.employment_status_scheduled",
            beforeSnapshot: { employmentStatus: employee.currentStatus },
            afterSnapshot: {
              employmentStatus: args.nextStatus,
              effectiveDate: args.effectiveDate,
            },
            metadata: {
              reason: args.reason.trim(),
              requiresFinalPay: separated,
            },
          },
        ],
        tx,
      );
      return phase1Success({ eventId: created.id, applied: false });
    });

    if (result.status !== "success") return result;
    if (args.effectiveDate <= manilaBusinessDate(now)) {
      const reconciled = await reconcileEmploymentStatusEvents({
        eventId: result.data.eventId,
        actorAccountId: args.actorAccountId,
        now,
        database,
      });
      return phase1Success({
        eventId: result.data.eventId,
        applied: reconciled.applied === 1,
      });
    }
    return result;
  } catch (error) {
    if (isUniqueViolation(error)) {
      return phase1Failure(
        "conflict",
        "Cancel the existing scheduled transition first.",
      );
    }
    throw error;
  }
}

export async function cancelEmploymentStatusTransition(
  args: {
    eventId: string;
    cancellationReason: string;
    actorAccountId: string;
  },
  dependencies: EmploymentLifecycleDependencies = {},
): Promise<Phase1MutationResult<{ eventId: string; employeeId: string }>> {
  const database = dependencies.database ?? db;
  const now = dependencies.clock?.() ?? new Date();
  return database.transaction(async (tx) => {
    await tx.execute(sql`
      select ${employeeEmploymentStatusEvents.id}
      from ${employeeEmploymentStatusEvents}
      where ${employeeEmploymentStatusEvents.id} = ${args.eventId}
      for update
    `);
    const event = await tx.query.employeeEmploymentStatusEvents.findFirst({
      where: and(
        eq(employeeEmploymentStatusEvents.id, args.eventId),
        eq(employeeEmploymentStatusEvents.state, "Scheduled"),
      ),
    });
    if (!event) {
      return phase1Failure("not-found", "Scheduled transition not found.");
    }
    await tx
      .update(employeeEmploymentStatusEvents)
      .set({
        state: "Cancelled",
        cancelledByAccountId: args.actorAccountId,
        cancellationReason: args.cancellationReason.trim(),
        cancelledAt: now,
        updatedAt: now,
      })
      .where(eq(employeeEmploymentStatusEvents.id, event.id));
    await recordAdminAuditEvents(
      [
        {
          actorUserId: args.actorAccountId,
          entityType: "employee_employment_status_event",
          entityId: event.id,
          subjectEmployeeId: event.employeeId,
          action: "employee.employment_status_cancelled",
          metadata: { cancellationReason: args.cancellationReason.trim() },
        },
      ],
      tx,
    );
    return phase1Success({ eventId: event.id, employeeId: event.employeeId });
  });
}

export async function reconcileEmploymentStatusEvents(args: {
  limit?: number;
  eventId?: string;
  actorAccountId?: string | null;
  now?: Date;
  database?: typeof db;
} = {}) {
  const today = manilaBusinessDate(args.now);
  const batchLimit = Math.min(200, Math.max(1, args.limit ?? 200));
  const conditions = [
    eq(employeeEmploymentStatusEvents.state, "Scheduled" as const),
    lte(employeeEmploymentStatusEvents.effectiveDate, today),
  ];
  if (args.eventId) conditions.push(eq(employeeEmploymentStatusEvents.id, args.eventId));

  const database = args.database ?? db;
  return database.transaction(async (tx) => {
    const now = args.now ?? new Date();
    const due = await tx
      .select()
      .from(employeeEmploymentStatusEvents)
      .where(and(...conditions))
      .orderBy(
        asc(employeeEmploymentStatusEvents.effectiveDate),
        asc(employeeEmploymentStatusEvents.id),
      )
      .limit(batchLimit)
      .for("update", { skipLocked: true });

    if (due.length === 0) {
      return { found: 0, applied: 0, remainingMayExist: false };
    }

    const employeeIds = due.map((event) => event.employeeId);
    const generalRows = await tx
      .select()
      .from(employeesGeneralInfo)
      .where(inArray(employeesGeneralInfo.employeeId, employeeIds));
    const accountRows = await tx
      .select()
      .from(authAccounts)
      .where(inArray(authAccounts.employeeId, employeeIds));
    const generalByEmployee = new Map(
      generalRows.map((row) => [row.employeeId, row]),
    );
    const accountByEmployee = new Map(
      accountRows.map((row) => [row.employeeId, row]),
    );
    const separatedAccountIds = due
      .filter((event) => isSeparatedStatus(event.nextStatus))
      .map((event) => accountByEmployee.get(event.employeeId)?.id)
      .filter((accountId): accountId is string => Boolean(accountId));

    await tx
      .update(employeeEmploymentStatusEvents)
      .set({
        state: "Applied",
        appliedAt: now,
        appliedByAccountId: args.actorAccountId ?? null,
        updatedAt: now,
      })
      .where(inArray(employeeEmploymentStatusEvents.id, due.map((event) => event.id)));

    await tx
      .insert(employeesGeneralInfo)
      .values(
        due.map((event) => ({
          employeeId: event.employeeId,
          employmentStatus: event.nextStatus,
          separationDate: isSeparatedStatus(event.nextStatus)
            ? event.effectiveDate
            : null,
          updatedAt: now,
        })),
      )
      .onConflictDoUpdate({
        target: employeesGeneralInfo.employeeId,
        set: {
          employmentStatus: sql`excluded.employment_status`,
          separationDate: sql`excluded.separation_date`,
          updatedAt: now,
        },
      });

    if (separatedAccountIds.length > 0) {
      await tx
        .update(authAccounts)
        .set({ status: "Disabled", updatedAt: now })
        .where(inArray(authAccounts.id, separatedAccountIds));
      await revokeAccountArtifactsForAccountIdsTx(
        tx,
        separatedAccountIds,
        now,
      );
    }

    const actorUserId =
      args.actorAccountId ?? "system:employment-reconciler";
    const auditEvents: AdminAuditEventInput[] = [];
    for (const event of due) {
      const general = generalByEmployee.get(event.employeeId);
      const account = accountByEmployee.get(event.employeeId);
      const separated = isSeparatedStatus(event.nextStatus);
      auditEvents.push({
        actorUserId,
        entityType: "employee_employment_status_event",
        entityId: event.id,
        subjectEmployeeId: event.employeeId,
        action: separated
          ? "employee.offboarding_applied"
          : "employee.employment_status_applied",
        beforeSnapshot: {
          employmentStatus: general?.employmentStatus ?? null,
          separationDate: general?.separationDate ?? null,
          accountStatus: account?.status ?? null,
        },
        afterSnapshot: {
          employmentStatus: event.nextStatus,
          separationDate: separated ? event.effectiveDate : null,
          accountStatus:
            separated && account ? "Disabled" : account?.status ?? null,
        },
        metadata: {
          reason: event.reason,
          effectiveDate: event.effectiveDate,
          requiresFinalPay: event.requiresFinalPay,
        },
      });

      if (separated && account) {
        auditEvents.push({
          actorUserId,
          entityType: "auth_account",
          entityId: account.id,
          subjectEmployeeId: event.employeeId,
          action: "account.sessions_revoked",
          metadata: {
            reason: "offboarding",
            employmentStatusEventId: event.id,
            effectiveDate: event.effectiveDate,
          },
        });
        auditEvents.push({
          actorUserId,
          entityType: "auth_account",
          entityId: account.id,
          subjectEmployeeId: event.employeeId,
          action: "account.disabled_for_offboarding",
          beforeSnapshot: { status: account.status },
          afterSnapshot: { status: "Disabled" },
          metadata: {
            employmentStatusEventId: event.id,
            effectiveDate: event.effectiveDate,
            reason: event.reason,
          },
        });
      }
    }
    await recordAdminAuditEvents(auditEvents, tx);

    return {
      found: due.length,
      applied: due.length,
      remainingMayExist: due.length === batchLimit,
    };
  });
}

export async function listEmploymentStatusEvents(employeeId: string) {
  return db.query.employeeEmploymentStatusEvents.findMany({
    where: eq(employeeEmploymentStatusEvents.employeeId, employeeId),
    orderBy: [asc(employeeEmploymentStatusEvents.effectiveDate)],
  });
}
