import "server-only";

import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  employeeProfileChangeRequests,
  employees,
  employeesLeaveRecords,
  managerScheduleChangeRequests,
} from "@/db/schema";

export type ApplicationQueueItem = {
  key: string;
  type: "Leave" | "Schedule" | "Profile change";
  employeeName: string;
  employeeNo: string;
  submittedAt: Date;
  summary: string;
  href: string;
};

function fullName(firstName: string, lastName: string) {
  return `${lastName}, ${firstName}`;
}

function toNumber(value: unknown) {
  const parsed = Number(value ?? 0);
  return Number.isFinite(parsed) ? parsed : 0;
}

export async function getApplicationQueueData() {
  const [leaveRows, scheduleRows, profileRows, leaveCountRows, scheduleCountRows, profileCountRows] =
    await Promise.all([
      db
        .select({
          id: employeesLeaveRecords.id,
          employeeNo: employees.employeeNo,
          firstName: employees.firstName,
          lastName: employees.lastName,
          leaveType: employeesLeaveRecords.leaveType,
          noOfDays: employeesLeaveRecords.noOfDays,
          dateFiled: employeesLeaveRecords.dateFiled,
          createdAt: employeesLeaveRecords.createdAt,
        })
        .from(employeesLeaveRecords)
        .innerJoin(employees, eq(employeesLeaveRecords.employeeId, employees.id))
        .where(
          and(
            eq(employeesLeaveRecords.leaveStatus, "Pending"),
            isNull(employeesLeaveRecords.deletedAt),
            isNull(employees.deletedAt),
          ),
        )
        .orderBy(desc(employeesLeaveRecords.createdAt))
        .limit(50),
      db
        .select({
          id: managerScheduleChangeRequests.id,
          employeeNo: employees.employeeNo,
          firstName: employees.firstName,
          lastName: employees.lastName,
          action: managerScheduleChangeRequests.action,
          payload: managerScheduleChangeRequests.payload,
          createdAt: managerScheduleChangeRequests.createdAt,
        })
        .from(managerScheduleChangeRequests)
        .innerJoin(employees, eq(managerScheduleChangeRequests.employeeId, employees.id))
        .where(
          and(
            eq(managerScheduleChangeRequests.status, "Pending"),
            isNull(employees.deletedAt),
          ),
        )
        .orderBy(desc(managerScheduleChangeRequests.createdAt))
        .limit(50),
      db
        .select({
          id: employeeProfileChangeRequests.id,
          employeeNo: employees.employeeNo,
          firstName: employees.firstName,
          lastName: employees.lastName,
          proposedValues: employeeProfileChangeRequests.proposedValues,
          createdAt: employeeProfileChangeRequests.createdAt,
        })
        .from(employeeProfileChangeRequests)
        .innerJoin(employees, eq(employeeProfileChangeRequests.employeeId, employees.id))
        .where(
          and(
            eq(employeeProfileChangeRequests.status, "Pending"),
            isNull(employees.deletedAt),
          ),
        )
        .orderBy(desc(employeeProfileChangeRequests.createdAt))
        .limit(50),
      db
        .select({ count: sql<number>`count(*)` })
        .from(employeesLeaveRecords)
        .innerJoin(employees, eq(employeesLeaveRecords.employeeId, employees.id))
        .where(
          and(
            eq(employeesLeaveRecords.leaveStatus, "Pending"),
            isNull(employeesLeaveRecords.deletedAt),
            isNull(employees.deletedAt),
          ),
        ),
      db
        .select({ count: sql<number>`count(*)` })
        .from(managerScheduleChangeRequests)
        .innerJoin(employees, eq(managerScheduleChangeRequests.employeeId, employees.id))
        .where(
          and(
            eq(managerScheduleChangeRequests.status, "Pending"),
            isNull(employees.deletedAt),
          ),
        ),
      db
        .select({ count: sql<number>`count(*)` })
        .from(employeeProfileChangeRequests)
        .innerJoin(employees, eq(employeeProfileChangeRequests.employeeId, employees.id))
        .where(
          and(
            eq(employeeProfileChangeRequests.status, "Pending"),
            isNull(employees.deletedAt),
          ),
        ),
    ]);

  const items: ApplicationQueueItem[] = [
    ...leaveRows.map((row) => ({
      key: `leave-${row.id}`,
      type: "Leave" as const,
      employeeName: fullName(row.firstName, row.lastName),
      employeeNo: row.employeeNo,
      submittedAt: row.createdAt,
      summary: `${row.leaveType} · ${Number(row.noOfDays)} day(s) · filed ${row.dateFiled}`,
      href: `/leaves/form?year=${row.dateFiled.slice(0, 4)}&leaveId=${row.id}`,
    })),
    ...scheduleRows.map((row) => {
      const dates = [...new Set(row.payload.effectiveDates ?? [])].filter(Boolean);
      const coverage =
        dates.length > 0
          ? dates.length === 1
            ? dates[0]
            : `${dates.length} selected dates`
          : [row.payload.effectiveFrom, row.payload.effectiveTo]
              .filter(Boolean)
              .join(" to ");

      return {
        key: `schedule-${row.id}`,
        type: "Schedule" as const,
        employeeName: fullName(row.firstName, row.lastName),
        employeeNo: row.employeeNo,
        submittedAt: row.createdAt,
        summary: `${row.action} schedule · ${coverage || "coverage not specified"}`,
        href: "/home/schedule-requests",
      };
    }),
    ...profileRows.map((row) => {
      const fields = Object.keys(row.proposedValues);
      return {
        key: `profile-${row.id}`,
        type: "Profile change" as const,
        employeeName: fullName(row.firstName, row.lastName),
        employeeNo: row.employeeNo,
        submittedAt: row.createdAt,
        summary: `${fields.length} field${fields.length === 1 ? "" : "s"}: ${fields.join(", ")}`,
        href: `/employeeMaster/profile-change-requests?status=Pending&search=${encodeURIComponent(row.employeeNo)}`,
      };
    }),
  ]
    .sort((left, right) => right.submittedAt.getTime() - left.submittedAt.getTime())
    .slice(0, 100);

  const counts = {
    leave: toNumber(leaveCountRows[0]?.count),
    schedule: toNumber(scheduleCountRows[0]?.count),
    profile: toNumber(profileCountRows[0]?.count),
  };

  return {
    counts,
    total: counts.leave + counts.schedule + counts.profile,
    items,
  };
}
