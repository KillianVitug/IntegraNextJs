import { hasDtrAccessColumn } from "@/lib/auth/dtrAccessSchema";
import "server-only";
import { and, eq, gte, inArray, isNull, lte, sql } from "drizzle-orm";
import type { DbClient } from "@/db";
import { CorrectionError } from "./biometricModel";
import type { WorkDay } from "@/lib/payroll/attendanceWorkbenchModel";
import { authAccounts, payrollPeriods, payrollRuns, payrollRunEmployees, employeesLeaveRecords as leaves, employeeAttendanceDayStatusOverrides as statuses, employeeAttendanceDayMetricOverrides as metrics, employeeAttendanceDayTypeOverrides as types, holidayYearCalendar as holidays } from "@/db/schema";
import { assertManagerCanAccessEmployee, getRoleForAccount } from "@/lib/auth/server";
import { PayrollValidationError } from "@/lib/payroll/validation";

export async function checkManagerAccess(tx: DbClient, accountId: string, employeeId: string, lock = false) {
  const query = tx.select({ status: authAccounts.status, employeeId:authAccounts.employeeId, allowed: await hasDtrAccessColumn(tx) ? authAccounts.canManageDtrCorrections : sql<boolean>`false` }).from(authAccounts).where(eq(authAccounts.id, accountId));
  const [actor] = await (lock ? query.for("share") : query);
  if (actor?.status !== "Active" || await getRoleForAccount(accountId, tx) !== "MANAGER")
    throw new PayrollValidationError("The requesting manager is no longer authorized.");
  if (actor.employeeId === employeeId)
    throw new CorrectionError("Another authorized manager or Payroll Admin must correct your own attendance.");
  if (!actor.allowed) {
    const message = "DTR correction access is off for this manager. Contact Access Management.";
    if (lock) throw new PayrollValidationError(message);
    throw new CorrectionError(message);
  }
  try {
    await assertManagerCanAccessEmployee({ accountId, employeeId, database: tx });
  } catch {
    throw new PayrollValidationError("The employee is unavailable to the requesting manager.");
  }
}

// Never infer an absence from a missing upload or exclude punches as a side effect.
export async function absenceBlock(tx: DbClient, employeeId: string, day: WorkDay) {
  if (!day.schedule?.checkInTime || !day.schedule.checkOutTime || day.rest)
    return "Only a scheduled working day can be marked absent.";
  if (day.records.length || day.attendance?.punches.length || day.attendance?.lateConflict || day.decision?.lateConflict)
    return "Punch evidence exists. Review it with Payroll Admin or use Fix biometrics.";
  if (day.decision?.planId) return "An approved decision already exists for this workday.";
  return attendanceConflict(tx,employeeId,day);
}

export async function attendanceConflict(tx: DbClient, employeeId: string, day: WorkDay) {
  const date = day.day;
  const [leave,status,metric,type,holiday] = await Promise.all([
    tx.select({id:leaves.id}).from(leaves).where(and(eq(leaves.employeeId,employeeId),isNull(leaves.deletedAt),
      inArray(leaves.leaveStatus,["Pending","Approved"]),
      sql`coalesce(${leaves.leaveStartDate},${leaves.dateFiled}) <= ${date}`,
      sql`coalesce(${leaves.leaveEndDate},${leaves.leaveStartDate},${leaves.dateFiled}) >= ${date}`)).limit(1),
    tx.select({id:statuses.id}).from(statuses).where(and(eq(statuses.employeeId,employeeId),eq(statuses.attendanceDate,date))).limit(1),
    tx.select({id:metrics.id}).from(metrics).where(and(eq(metrics.employeeId,employeeId),eq(metrics.attendanceDate,date))).limit(1),
    tx.select({id:types.id}).from(types).where(and(eq(types.employeeId,employeeId),eq(types.attendanceDate,date))).limit(1),
    tx.select({id:holidays.id}).from(holidays).where(and(eq(holidays.status,"Confirmed"),lte(holidays.holidayDate,date),
      sql`coalesce(${holidays.holidayDate2},${holidays.holidayDate}) >= ${date}`)).limit(1)
  ]);
  if (leave.length || day.leave) return "Pending or approved leave covers this date. Ask Payroll Admin to review it.";
  if (status.length || metric.length || type.length || holiday.length)
    return "A holiday or attendance override requires Payroll Admin review.";
  return null;
}

export async function checkOpenDays(tx: DbClient, employeeId: string, days: string[]) {
  const dates = [...new Set(days)].sort();
  const range = and(lte(payrollPeriods.startDate, dates[dates.length - 1]), gte(payrollPeriods.endDate, dates[0]));
  const periods = await tx.select({ id: payrollPeriods.id, status: payrollPeriods.status, start: payrollPeriods.startDate, end: payrollPeriods.endDate })
    .from(payrollPeriods).where(range);
  const runs = await tx.select({ id: payrollRuns.id }).from(payrollRuns)
    .innerJoin(payrollPeriods, eq(payrollPeriods.id, payrollRuns.payrollPeriodId))
    .innerJoin(payrollRunEmployees, eq(payrollRunEmployees.payrollRunId, payrollRuns.id))
    .where(and(range, eq(payrollRunEmployees.employeeId, employeeId), inArray(payrollRuns.status, ["Approved", "Posted"]))).limit(1);
  if (runs.length || periods.some(p => p.status !== "Open") || dates.some(d => !periods.some(p => p.start <= d && p.end >= d)))
    throw new PayrollValidationError("This day or a related overnight date is protected or unavailable. Contact Payroll Admin.");
}
